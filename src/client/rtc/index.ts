import { RoomAudio } from './audio';
import { RoomChat } from './chat';
import { FILE_CHANNEL } from './fileTransfer';
import type { PreparedImage } from './imageFiles';
import type { ComposerSegment } from './chatSegments';
import { assessQuality, connectionRoute, initialStats, isConnected, limitBitrate, sampleStats } from './diagnostics';
import type { PreviousSample, QualityHistory } from './diagnostics';
import { customTurnServer } from './turn';
import { SCREEN_CHANNEL, ScreenShare } from './screenShare';
import { logger } from '../state/debug';
import type { MeshOptions, MeshSettings, PeerGain, PeerStats, Signal } from './types';
export * from './types';

const stunServers: RTCIceServer[] = import.meta.env.DEV ? [] : [{ urls: 'stun:stun.cloudflare.com:3478' }];
const DIRECT: RTCConfiguration = { iceServers: stunServers, iceTransportPolicy: 'all', bundlePolicy: 'max-bundle' };
const isRelayCandidate = (line: string) => /\btyp relay\b/.test(line);
const METER_INTERVAL_MS = 100;
interface Peer {
  id: string;
  pc: RTCPeerConnection;
  audio?: RTCRtpTransceiver;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  pendingCandidates: RTCIceCandidateInit[];
  incoming: Promise<void>;
  stats: PeerStats;
  sample: PreviousSample;
  quality: QualityHistory;
  polling: boolean;
  requestSent: boolean;
  requestReceived: boolean;
  prompt: boolean;
  authorized: boolean;
  declined: boolean;
  lastAttempt: number;
  recovery?: number;
}

export class MeshTransport {
  private peers = new Map<string, Peer>();
  private settings: MeshSettings;
  private username: string;
  private audio: RoomAudio;
  private chat: RoomChat;
  private screen: ScreenShare;
  private closed = false;
  private capturing?: Promise<void>;
  private levelTimer: number;
  private statsTimer: number;
  private level = 0;
  private peak = 0;
  private clipping = false;
  private probes = new Set<() => void>();
  setCaptionSink(sink: ((id: string, samples: Float32Array) => void) | null) {
    this.audio.setCaptionSink(sink);
  }

  constructor(private options: MeshOptions) {
    this.settings = options.settings;
    this.username = options.username;
    this.audio = new RoomAudio(this.settings, () => this.publish(), (reason, details) => {
      logger.warn('audio', 'RNNoise fallback', { ...details, reason });
      options.onError('增强降噪不可用，详情见音频设置。');
    }, () => {
      logger.warn('audio', 'Noise gate unavailable');
      options.onError('噪声门无法启动，已旁路。');
    }, () => { void this.syncMicrophoneTrack().catch(error => this.report(error)); });
    this.audio.captionSelfId = options.selfId;
    this.chat = new RoomChat(options.roomId, options.selfId, () => this.publish(), options.onError, options.onMessage);
    this.screen = new ScreenShare(() => this.settings, () => this.publish());
    this.chat.shareHistory = this.settings.shareHistory;
    this.chat.historyBudgetMB = this.settings.historyBudgetMB;
    this.chat.historyMessageLimit = this.settings.historyMessageLimit;
    this.chat.peerBandwidth = id => this.peers.get(id)?.stats.outgoingKbps ?? this.chat.measuredLink(id);
    this.levelTimer = window.setInterval(() => this.meter(), METER_INTERVAL_MS);
    this.statsTimer = this.startStatsTimer();
    window.addEventListener('online', this.reconnect);
  }
  private startStatsTimer() {
    return window.setInterval(() => {
      const peers = [...this.peers.values()];
      void Promise.all(peers.map(p => this.measure(p, true))).then(() => {
        if (this.closed) return;
        const connected = peers.filter(p => this.active(p) && p.pc.connectionState === 'connected');
        for (const p of connected) if (!p.stats.outgoingKbps) this.chat.probeLink(p.id);
        const estimates = connected.map(p => this.chat.peerBandwidth?.(p.id))
          .filter((value): value is number => value !== undefined && Number.isFinite(value) && value > 0);
        this.chat.localBandwidth = estimates.length ? Math.min(...estimates) : undefined;
        this.screen.measure(this.chat.localBandwidth);
        this.chat.publishBandwidth();
        this.publish();
      });
    }, this.settings.showNetworkRates ? this.settings.networkIntervalMs : 3000);
  }
  private active(p: Peer) { return !this.closed && this.peers.get(p.id) === p; }
  private publish() {
    if (this.closed) return;
    this.options.onChange({
      messages: this.chat.list, syncing: this.chat.syncing, typingUsers: this.chat.typingUsers,
      peers: Object.fromEntries([...this.peers].map(([id, p]) => [id, { ...p.stats,
        iceState: p.pc.iceConnectionState, connectionState: p.pc.connectionState, chatReady: this.chat.ready(id) }])),
      inputLevel: this.audio.muted ? 0 : this.level, micReady: this.audio.ready, muted: this.audio.muted,
      selfSpeaking: this.audio.selfSpeaking, audio: this.audio.diagnostics,
      deafened: this.audio.deafened, relayRequests: [...this.peers.values()].filter(p => p.prompt).map(p => p.id),
      meshKbps: this.chat.meshBandwidth,
      screens: this.screen.snapshot,
    });
  }
  private meter() {
    const now = performance.now();
    const wasSpeaking = this.audio.selfSpeaking;
    const level = this.audio.sampleInput(now);
    // Suppress small changes in the display meter. The detector uses the unrounded samples.
    const levelChanged = Math.abs(this.level - level) >= 0.01 || (level === 0 && this.level !== 0);
    if (levelChanged) this.level = level;
    const { peak, clipping } = this.audio.diagnostics;
    const peakChanged = Math.abs(this.peak - peak) >= 0.01 || clipping !== this.clipping;
    if (peakChanged) { this.peak = peak; this.clipping = clipping; }
    let changed = levelChanged || peakChanged || wasSpeaking !== this.audio.selfSpeaking;
    for (const p of this.peers.values()) {
      const speaking = this.audio.isSpeaking(p.id, now);
      changed ||= p.stats.speaking !== speaking;
      p.stats.speaking = speaking;
    }
    if (changed) this.publish();
  }
  private async measure(p: Peer, periodic = false) {
    if (p.polling) return;
    p.polling = true;
    try {
      const baseline = p.sample;
      const stats = await sampleStats(p.pc, periodic ? baseline : {}, p.audio);
      if (!this.active(p) || baseline !== p.sample) return;
      if (periodic) {
        const before = p.quality.quality;
        assessQuality(p.quality, stats);
        if (p.quality.quality !== before) logger.info('webrtc', 'Peer connection quality changed', { quality: p.quality.quality });
      }
      p.stats = { ...stats, quality: p.quality.quality, speaking: p.stats.speaking, bitrateLimitKbps: p.stats.bitrateLimitKbps };
      this.publish();
      await this.applyBitrate(p);
    } catch { /* An unnegotiated or closing sender can temporarily reject get/setParameters. */ }
    finally { p.polling = false; }
  }
  setUsername(value: string) { this.username = value; }
  setMonitor(enabled: boolean) { return this.audio.setMonitor(enabled); }
  calibrateGate() { return this.audio.calibrateGate(); }
  setMuted(value: boolean) {
    this.audio.setMuted(value);
    if (!value && !this.audio.ready) void this.startMicrophone().catch(e => this.report(e));
  }
  setPushActive(value: boolean) { this.audio.setPushActive(value); }
  setDeafened(value: boolean) { this.audio.setDeafened(value); }
  playMembershipSound(event: 'join' | 'leave') { this.audio.playMembershipSound(event); }
  playMessageSound() { this.audio.playMessageSound(); }
  setTyping(active: boolean) { this.chat.setTyping(active); }
  peerVolume(id: string) { return this.audio.peerVolume(id); }
  setPeerVolume(id: string, value: PeerGain | undefined) { this.audio.setPeerVolume(id, value); }
  sendChat(text: string) { this.chat.send(text, this.username); }
  sendImage(image: PreparedImage, signal?: AbortSignal) { return this.chat.sendImage(image, this.username, signal); }
  sendRich(parts: readonly ComposerSegment[], signal?: AbortSignal) { return this.chat.sendRich(parts, this.username, signal); }
  imageBlob(id: string) { return this.chat.imageBlob(id); }
  startScreenShare() { return this.screen.start(); }
  stopScreenShare() { this.screen.stop(); }
  watchScreens(ids: string[]) { this.screen.setViewers(ids); }
  startMicrophone(): Promise<void> {
    if (this.audio.ready || this.closed) return Promise.resolve();
    this.capturing ??= this.audio.capture().then(() => this.syncMicrophoneTrack()).finally(() => { this.capturing = undefined; });
    return this.capturing;
  }
  private async syncMicrophoneTrack() {
    if (this.closed) return;
    const track = this.audio.track;
    await Promise.all([...this.peers.values()].map(async p => {
      if (p.audio && p.audio.sender.track !== track) {
        await p.audio.sender.replaceTrack(track);
        await this.applyBitrate(p);
      }
    }));
  }
  async setSettings(settings: MeshSettings) {
    const old = this.settings;
    if ((Object.keys(old) as (keyof MeshSettings)[]).every(key => old[key] === settings[key])) return;
    const relayChanged = old.turnUrl !== settings.turnUrl ||
      old.turnUsername !== settings.turnUsername || old.turnPassword !== settings.turnPassword;
    this.settings = settings;
    if (old.screenMode !== settings.screenMode || old.screenResolution !== settings.screenResolution ||
      old.screenFps !== settings.screenFps || old.screenBitrateKbps !== settings.screenBitrateKbps ||
      old.screenQuality !== settings.screenQuality || old.screenAudio !== settings.screenAudio) this.screen.configure();
    this.chat.shareHistory = settings.shareHistory;
    this.chat.historyBudgetMB = settings.historyBudgetMB;
    this.chat.historyMessageLimit = settings.historyMessageLimit;
    if (old.showNetworkRates !== settings.showNetworkRates || old.networkIntervalMs !== settings.networkIntervalMs) {
      clearInterval(this.statsTimer);
      this.statsTimer = this.startStatsTimer();
    }
    const bitrateChanged = old.bitrateMode !== settings.bitrateMode || old.maxBitrateKbps !== settings.maxBitrateKbps;
    const bitrateUpdate = bitrateChanged ? Promise.all([...this.peers.values()].map(peer => this.applyBitrate(peer))) : undefined;
    if (relayChanged || old.relayPolicy !== settings.relayPolicy) {
      for (const p of [...this.peers.values()]) {
        if (!this.relayAllowed && (p.authorized || p.prompt || p.requestSent || p.requestReceived)) {
          this.denyRelay(p.id);
        } else if (p.prompt && settings.relayPolicy === 'auto') {
          this.allowRelay(p.id);
        } else if (p.authorized && relayChanged) {
          this.installRelay(p);
        } else if (!p.authorized && this.broken(p)) {
          p.declined = false;
          this.considerRelay(p);
        }
      }
    }
    await this.audio.configure(settings);
    await this.syncMicrophoneTrack();
    await bitrateUpdate;
    this.publish();
  }
  private async applyBitrate(peer: Peer) {
    const sender = peer.audio?.sender;
    try {
      const cap = await limitBitrate(sender, this.settings, peer.stats);
      if (cap !== undefined && this.active(peer) && sender === peer.audio?.sender && peer.stats.bitrateLimitKbps !== cap / 1000) {
        peer.stats = { ...peer.stats, bitrateLimitKbps: cap / 1000 };
        this.publish();
      }
    }
    catch { /* A sender without negotiated encodings is retried when connected and during stats sampling. */ }
  }
  private report(error: unknown) {
    if (this.closed) return;
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      this.options.onError('麦克风权限未开启，可以继续文字聊天。');
    } else if (error instanceof DOMException && error.name === 'NotFoundError') {
      this.options.onError('未找到可用的麦克风，可以继续文字聊天。');
    } else this.options.onError(error instanceof Error ? error.message : '连接发生错误，请重试。');
  }

  setPeers(ids: string[], replaced: string[] = []) {
    if (this.closed) return;
    for (const id of replaced) this.remove(id);
    const membership = new Set(ids);
    membership.delete(this.options.selfId);
    for (const id of this.peers.keys()) if (!membership.has(id)) this.remove(id);
    for (const id of membership) if (!this.peers.has(id)) this.create(id);
    this.publish();
  }
  private create(id: string) {
    logger.info('webrtc', 'Creating peer connection');
    const pc = new RTCPeerConnection(DIRECT);
    const p: Peer = { id, pc, polite: this.options.selfId > id, makingOffer: false, ignoreOffer: false,
      pendingCandidates: [], incoming: Promise.resolve(), stats: initialStats(pc), sample: {}, polling: false,
      quality: { quality: 'unknown', weak: 0, normal: 0 },
      requestSent: false, requestReceived: false, prompt: false, authorized: false, declined: false, lastAttempt: 0 };
    this.peers.set(id, p);
    this.screen.addPeer(id, pc, !p.polite);
    pc.onicecandidate = ({ candidate }) => {
      if (candidate && this.active(p) && (p.authorized || !isRelayCandidate(candidate.candidate))) {
        this.options.sendSignal(id, { candidate: candidate.toJSON() });
      }
    };
    pc.ontrack = ({ track, transceiver }) => {
      if (!this.active(p)) return;
      const slots = pc.getTransceivers();
      const microphone = slots.find(slot => slot.receiver.track.kind === 'audio');
      if (transceiver === microphone) this.audio.attach(id, track);
      else this.screen.receiveTrack(id, transceiver.receiver, track);
    };
    const bind = (channel: RTCDataChannel) => {
      if (!this.active(p)) { channel.close(); return; }
      if (channel.label === FILE_CHANNEL) this.chat.bindFiles(id, channel, () => pc.sctp?.maxMessageSize);
      else if (channel.label === SCREEN_CHANNEL) this.screen.bind(id, channel);
      else this.chat.bind(id, channel);
    };
    pc.ondatachannel = ({ channel }) => bind(channel);
    pc.onnegotiationneeded = async () => {
      try {
        p.makingOffer = true;
        await pc.setLocalDescription();
        if (this.active(p) && pc.localDescription) this.options.sendSignal(id, { description: pc.localDescription.toJSON() });
      } catch { if (this.active(p)) this.report(new Error('语音连接协商失败，请重新加入房间。')); }
      finally { p.makingOffer = false; }
    };
    pc.onconnectionstatechange = pc.oniceconnectionstatechange = () => this.connectionChanged(p);
    if (!p.polite) {
      p.audio = pc.addTransceiver(this.audio.track ?? 'audio', { direction: 'sendrecv' });
      this.preferOpus(p.audio);
      bind(pc.createDataChannel('meshchat-chat', { ordered: true }));
      bind(pc.createDataChannel(FILE_CHANNEL, { ordered: true }));
      bind(pc.createDataChannel(SCREEN_CHANNEL, { ordered: true }));
      void this.applyBitrate(p);
    }
    this.schedule(p, 15000);
  }
  private preferOpus(transceiver: RTCRtpTransceiver) {
    const codecs = RTCRtpReceiver.getCapabilities?.('audio')?.codecs;
    if (!codecs || !transceiver.setCodecPreferences) return;
    const opus = codecs.filter(c => c.mimeType.toLowerCase() === 'audio/opus');
    if (opus.length) transceiver.setCodecPreferences([...opus, ...codecs.filter(c => !opus.includes(c))]);
  }
  receiveSignal(from: string, signal: Signal) {
    const p = this.peers.get(from);
    if (!p || this.closed) return;
    // Apply incoming messages in WS order even when applying SDP yields to another event.
    p.incoming = p.incoming.then(async () => {
      if (!this.active(p)) return;
      const pc = p.pc;
      if (signal.relay) { this.receiveRelay(p, signal.relay); return; }
      if (signal.description) {
        const desc = signal.description;
        const offer = desc.type === 'offer';
        const collision = offer && (p.makingOffer || pc.signalingState !== 'stable');
        p.ignoreOffer = !p.polite && collision;
        if (p.ignoreOffer) return;
        if (desc.type === 'answer' && pc.signalingState !== 'have-local-offer') return;
        const sdp = p.authorized ? desc.sdp : desc.sdp?.split('\r\n').filter(line =>
          !line.startsWith('a=candidate:') || !isRelayCandidate(line)).join('\r\n');
        await pc.setRemoteDescription({ type: desc.type, sdp });
        if (!this.active(p)) return;
        if (offer) {
          this.screen.prepareAnswer(from);
          p.audio = pc.getTransceivers().find(t => t.receiver.track.kind === 'audio');
          if (p.audio) {
            p.audio.direction = 'sendrecv';
            await p.audio.sender.replaceTrack(this.audio.track);
            void this.applyBitrate(p);
          }
          await pc.setLocalDescription();
          if (this.active(p) && pc.localDescription) this.options.sendSignal(from, { description: pc.localDescription.toJSON() });
        }
        this.screen.negotiated(from);
        for (const c of p.pendingCandidates.splice(0)) await this.addIce(p, c);
      } else if (signal.candidate && !p.ignoreOffer) {
        if (p.pc.remoteDescription) await this.addIce(p, signal.candidate);
        else if (p.pendingCandidates.length < 128) p.pendingCandidates.push(signal.candidate);
      }
    }).catch(() => {
      if (this.active(p)) this.report(new Error('无法应用房间信令，请检查连接或重新加入。'));
    });
  }
  private async addIce(p: Peer, candidate: RTCIceCandidateInit) {
    if (!p.authorized && isRelayCandidate(candidate.candidate ?? '')) return;
    try { await p.pc.addIceCandidate(candidate); }
    catch (e) {
      // Trickle ICE for a superseded generation can follow its replacement SDP.
      if (!(e instanceof DOMException && e.name === 'OperationError')) throw e;
    }
  }
  private broken(p: Peer) {
    return !['connected', 'completed'].includes(p.pc.iceConnectionState) && p.pc.connectionState !== 'connected';
  }
  private schedule(p: Peer, delay: number) {
    clearTimeout(p.recovery);
    p.recovery = window.setTimeout(() => {
      if (this.active(p) && this.broken(p)) this.considerRelay(p);
    }, delay);
  }
  private connectionChanged(p: Peer) {
    if (!this.active(p)) return;
    const pc = p.pc;
    logger.debug('webrtc', 'Peer transport state changed', { ice: pc.iceConnectionState, connection: pc.connectionState });
    p.stats.route = connectionRoute(pc);
    p.stats.connectionState = pc.connectionState;
    p.stats.iceState = pc.iceConnectionState;
    if (!isConnected(p.stats)) {
      p.stats.quality = assessQuality(p.quality, p.stats);
      p.sample = {};
      this.chat.clearTyping(p.id);
    }
    if (!this.broken(p)) {
      clearTimeout(p.recovery);
      if (!p.requestReceived) p.prompt = false;
      void this.measure(p);
    } else if (pc.iceConnectionState === 'failed' || pc.connectionState === 'failed') this.considerRelay(p);
    else if (pc.iceConnectionState === 'disconnected') {
      this.restartIce(pc);
      this.schedule(p, 10000);
    }
    this.publish();
  }
  private reconnect = () => {
    for (const p of this.peers.values()) if (this.broken(p)) { this.restartIce(p.pc); this.schedule(p, 12000); }
  };

  private restartIce(pc: RTCPeerConnection) {
    logger.info('webrtc', 'Restarting ICE');
    pc.restartIce();
  }
  private get relayAllowed() {
    return this.settings.relayPolicy !== 'direct' && Boolean(this.settings.turnUrl.trim());
  }
  private considerRelay(p: Peer) {
    if (p.authorized) {
      if (Date.now() - p.lastAttempt > 20000) this.installRelay(p);
      return;
    }
    if (!this.relayAllowed || p.declined) {
      if (Date.now() - p.lastAttempt > 15000) { p.lastAttempt = Date.now(); this.restartIce(p.pc); }
      return;
    }
    if (p.requestSent) return;
    if (this.settings.relayPolicy === 'auto') this.allowRelay(p.id);
    else { p.prompt = true; this.publish(); }
  }
  private receiveRelay(p: Peer, action: NonNullable<Signal['relay']>) {
    if (action === 'decline') {
      this.revoke(p);
    } else if (action === 'request') {
      p.requestReceived = true;
      if (!this.relayAllowed || p.declined) this.denyRelay(p.id);
      else if (this.settings.relayPolicy === 'auto' || p.requestSent || p.authorized) this.allowRelay(p.id);
      else { p.prompt = true; this.publish(); }
    } else if (p.requestSent && !p.declined && this.relayAllowed) {
      this.authorize(p);
    }
  }
  allowRelay(id: string) {
    logger.info('webrtc', 'TURN relay accepted');
    const p = this.peers.get(id);
    if (!p || !this.relayAllowed) return;
    p.prompt = false;
    p.declined = false;
    if (p.requestReceived) {
      this.options.sendSignal(id, { relay: 'accept' });
      this.authorize(p);
    } else if (!p.requestSent) {
      p.requestSent = true;
      this.options.sendSignal(id, { relay: 'request' });
    }
    this.publish();
  }
  private authorize(p: Peer) {
    p.prompt = false;
    if (!p.authorized) {
      p.authorized = true;
      this.installRelay(p);
    }
    this.publish();
  }
  denyRelay(id: string) {
    logger.info('webrtc', 'TURN relay declined');
    const p = this.peers.get(id);
    if (!p) return;
    this.options.sendSignal(id, { relay: 'decline' });
    this.revoke(p);
  }
  private revoke(p: Peer) {
    if (p.authorized) {
      // Stop an already selected relay path immediately, on both endpoints.
      this.remove(p.id);
      this.create(p.id);
      p = this.peers.get(p.id)!;
    }
    p.declined = true;
    p.requestSent = p.requestReceived = p.prompt = false;
    this.publish();
  }
  private installRelay(p: Peer) {
    if (!this.active(p) || !p.authorized) return;
    p.lastAttempt = Date.now();
    try {
      const server = customTurnServer(this.settings);
      if (!server) return;
      p.pc.setConfiguration({ ...DIRECT, iceServers: [...stunServers, server] });
      this.restartIce(p.pc);
    } catch { this.options.onError('TURN 服务测试失败。'); }
  }
  async testTurn(): Promise<boolean> {
    const server = customTurnServer(this.settings);
    if (this.closed || !server) return false;
    let pc: RTCPeerConnection;
    try { pc = new RTCPeerConnection({ iceServers: [server], iceTransportPolicy: 'relay' }); }
    catch { throw new Error('TURN 服务测试失败。'); }
    return new Promise<boolean>(resolve => {
      const finish = (value: boolean) => {
        clearTimeout(timer);
        this.probes.delete(cancel);
        pc.onicecandidate = null;
        pc.close();
        resolve(value);
      };
      const cancel = () => finish(false);
      const timer = window.setTimeout(cancel, 12000);
      this.probes.add(cancel);
      pc.onicecandidate = ({ candidate }) => {
        if (!candidate) finish(false);
        else if (candidate.type === 'relay' || isRelayCandidate(candidate.candidate)) finish(true);
      };
      pc.createDataChannel('probe');
      void pc.setLocalDescription().catch(() => finish(false));
    });
  }
  private remove(id: string) {
    const p = this.peers.get(id);
    if (!p) return;
    this.peers.delete(id);
    clearTimeout(p.recovery);
    p.pc.ontrack = p.pc.onicecandidate = p.pc.onnegotiationneeded = p.pc.ondatachannel = null;
    p.pc.onconnectionstatechange = p.pc.oniceconnectionstatechange = null;
    this.chat.remove(id);
    this.screen.remove(id);
    p.pc.close();
    logger.info('webrtc', 'Peer connection closed');
    this.audio.detach(id);
  }
  close(withLeaveSound = false) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.levelTimer);
    clearInterval(this.statsTimer);
    window.removeEventListener('online', this.reconnect);
    for (const cancel of this.probes) cancel();
    this.screen.close();
    for (const id of this.peers.keys()) this.remove(id);
    this.chat.close();
    this.audio.close(withLeaveSound);
  }
}
