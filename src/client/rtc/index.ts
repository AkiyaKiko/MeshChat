import { RoomAudio } from './audio';
import { RoomChat } from './chat';
import { connectionRoute, initialStats, limitBitrate, sampleStats } from './diagnostics';
import type { PreviousSample } from './diagnostics';
import type { MeshOptions, MeshSettings, PeerStats, Signal } from './types';
export * from './types';

const iceServers: RTCIceServer[] = import.meta.env.DEV ? [] : [{ urls: 'stun:stun.cloudflare.com:3478' }];
const DIRECT: RTCConfiguration = { iceServers, iceTransportPolicy: 'all', bundlePolicy: 'max-bundle' };
const isRelayCandidate = (line: string) => /\btyp relay\b/.test(line);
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
  polling: boolean;
  requestSent: boolean;
  requestReceived: boolean;
  prompt: boolean;
  authorized: boolean;
  declined: boolean;
  installing: boolean;
  lastAttempt: number;
  recovery?: number;
  renew?: number;
}

export class MeshTransport {
  private peers = new Map<string, Peer>();
  private settings: MeshSettings;
  private username: string;
  private audio: RoomAudio;
  private chat: RoomChat;
  private closed = false;
  private capturing?: Promise<void>;
  private levelTimer: number;
  private statsTimer: number;
  private level = 0;
  private cloudCredentials?: { refreshAt: number; value: ReturnType<MeshOptions['getTurn']> };
  private relayRevision = 0;
  private probes = new Set<() => void>();

  constructor(private options: MeshOptions) {
    this.settings = options.settings;
    this.username = options.username;
    this.audio = new RoomAudio(this.settings, () => this.publish());
    this.chat = new RoomChat(options.roomId, options.selfId, () => this.publish(), options.onError);
    this.chat.shareHistory = this.settings.shareHistory;
    this.levelTimer = window.setInterval(() => this.meter(), 180);
    this.statsTimer = window.setInterval(() => {
      for (const p of this.peers.values()) void this.measure(p);
    }, 3000);
    window.addEventListener('online', this.reconnect);
  }
  private active(p: Peer) { return !this.closed && this.peers.get(p.id) === p; }
  private publish() {
    if (this.closed) return;
    this.options.onChange({
      messages: this.chat.list, syncing: this.chat.syncing,
      peers: Object.fromEntries([...this.peers].map(([id, p]) => [id, { ...p.stats,
        iceState: p.pc.iceConnectionState, connectionState: p.pc.connectionState, chatReady: this.chat.ready(id) }])),
      inputLevel: this.audio.muted ? 0 : this.level, micReady: this.audio.ready, muted: this.audio.muted,
      deafened: this.audio.deafened, relayRequests: [...this.peers.values()].filter(p => p.prompt).map(p => p.id),
    });
  }
  private meter() {
    const level = Math.round(this.audio.inputLevel * 20) / 20;
    let changed = this.level !== level;
    this.level = level;
    for (const p of this.peers.values()) {
      const speaking = this.audio.isSpeaking(p.id);
      changed ||= p.stats.speaking !== speaking;
      p.stats.speaking = speaking;
    }
    if (changed) this.publish();
  }
  private async measure(p: Peer) {
    if (p.polling) return;
    p.polling = true;
    try {
      const stats = await sampleStats(p.pc, p.sample);
      if (!this.active(p)) return;
      p.stats = { ...stats, speaking: p.stats.speaking };
      this.publish();
      await limitBitrate(p.audio?.sender, this.settings, stats);
    } catch { /* An unnegotiated or closing sender can temporarily reject get/setParameters. */ }
    finally { p.polling = false; }
  }
  setUsername(value: string) { this.username = value; }
  setMuted(value: boolean) {
    this.audio.setMuted(value);
    if (!value && !this.audio.ready) void this.startMicrophone().catch(e => this.report(e));
  }
  setPushActive(value: boolean) { this.audio.setPushActive(value); }
  setDeafened(value: boolean) { this.audio.setDeafened(value); }
  playMembershipSound(event: 'join' | 'leave') { this.audio.playMembershipSound(event); }
  setPeerVolume(id: string, value: number) { this.audio.setPeerVolume(id, value); }
  sendChat(text: string) { this.chat.send(text, this.username); }
  startMicrophone(): Promise<void> {
    if (this.audio.ready || this.closed) return Promise.resolve();
    this.capturing ??= this.audio.capture().then(async () => {
      if (this.closed) return;
      await Promise.all([...this.peers.values()].map(async p => {
        if (p.audio) await p.audio.sender.replaceTrack(this.audio.track);
      }));
    }).finally(() => { this.capturing = undefined; });
    return this.capturing;
  }
  async setSettings(settings: MeshSettings) {
    const old = this.settings;
    const relayChanged = old.relayProvider !== settings.relayProvider || old.turnUrl !== settings.turnUrl ||
      old.turnUsername !== settings.turnUsername || old.turnPassword !== settings.turnPassword;
    if (relayChanged) this.relayRevision++;
    this.settings = settings;
    this.chat.shareHistory = settings.shareHistory;
    for (const p of [...this.peers.values()]) {
      if (!this.relayAllowed && (p.authorized || p.prompt || p.requestSent || p.requestReceived)) {
        this.denyRelay(p.id);
      } else if (p.prompt && settings.relayPolicy === 'auto') {
        this.allowRelay(p.id);
      } else if (p.authorized && relayChanged) {
        void this.installRelay(p);
      } else if ((relayChanged || old.relayPolicy !== settings.relayPolicy) && !p.authorized && this.broken(p)) {
        p.declined = false;
        this.considerRelay(p);
      }
      void this.measure(p);
    }
    await this.audio.configure(settings);
    this.publish();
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
    const pc = new RTCPeerConnection(DIRECT);
    const p: Peer = { id, pc, polite: this.options.selfId > id, makingOffer: false, ignoreOffer: false,
      pendingCandidates: [], incoming: Promise.resolve(), stats: initialStats(pc), sample: {}, polling: false,
      requestSent: false, requestReceived: false, prompt: false, authorized: false, declined: false,
      installing: false, lastAttempt: 0 };
    this.peers.set(id, p);
    pc.onicecandidate = ({ candidate }) => {
      if (candidate && this.active(p) && (p.authorized || !isRelayCandidate(candidate.candidate))) {
        this.options.sendSignal(id, { candidate: candidate.toJSON() });
      }
    };
    pc.ontrack = ({ track }) => {
      if (track.kind === 'audio' && this.active(p)) this.audio.attach(id, track);
    };
    pc.ondatachannel = ({ channel }) => { if (this.active(p)) this.chat.bind(id, channel); };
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
      this.chat.bind(id, pc.createDataChannel('meshchat-chat', { ordered: true }));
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
          p.audio = pc.getTransceivers().find(t => t.receiver.track.kind === 'audio');
          if (p.audio) {
            p.audio.direction = 'sendrecv';
            await p.audio.sender.replaceTrack(this.audio.track);
          }
          await pc.setLocalDescription();
          if (this.active(p) && pc.localDescription) this.options.sendSignal(from, { description: pc.localDescription.toJSON() });
        }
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
    p.stats.route = connectionRoute(pc);
    if (!this.broken(p)) {
      clearTimeout(p.recovery);
      if (!p.requestReceived) p.prompt = false;
      void this.measure(p);
    } else if (pc.iceConnectionState === 'failed' || pc.connectionState === 'failed') this.considerRelay(p);
    else if (pc.iceConnectionState === 'disconnected') {
      pc.restartIce();
      this.schedule(p, 10000);
    }
    this.publish();
  }
  private reconnect = () => {
    for (const p of this.peers.values()) if (this.broken(p)) { p.pc.restartIce(); this.schedule(p, 12000); }
  };
  private get relayAllowed() {
    return this.settings.relayPolicy !== 'direct' && (!import.meta.env.DEV || this.settings.relayProvider === 'custom');
  }
  private considerRelay(p: Peer) {
    if (p.authorized) {
      if (!p.installing && Date.now() - p.lastAttempt > 20000) void this.installRelay(p);
      return;
    }
    if (!this.relayAllowed || p.declined) {
      if (Date.now() - p.lastAttempt > 15000) { p.lastAttempt = Date.now(); p.pc.restartIce(); }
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
      void this.installRelay(p);
    }
    this.publish();
  }
  denyRelay(id: string) {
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
  private async servers() {
    if (this.settings.relayProvider === 'custom') {
      const urls = this.settings.turnUrl.trim().split(/[\s,]+/).filter(Boolean);
      if (!urls.length || urls.some(url => !/^turns?:[^/\s]+$/i.test(url))) throw new Error('请输入有效的 turn: 或 turns: 服务器地址。');
      return [{ urls, username: this.settings.turnUsername, credential: this.settings.turnPassword }];
    }
    if (!this.cloudCredentials || Date.now() >= this.cloudCredentials.refreshAt) {
      const value = this.options.getTurn();
      const credentials = { refreshAt: Infinity, value };
      this.cloudCredentials = credentials;
      value.then(({ expiresAt }) => {
        const ttl = expiresAt - Date.now();
        credentials.refreshAt = expiresAt - Math.min(60000, Math.max(0, ttl / 5));
      }, () => { if (this.cloudCredentials === credentials) this.cloudCredentials = undefined; });
    }
    return (await this.cloudCredentials.value).iceServers;
  }
  private async installRelay(p: Peer) {
    if (!p.authorized || p.installing) return;
    const revision = this.relayRevision;
    p.installing = true;
    p.lastAttempt = Date.now();
    try {
      const servers = await this.servers();
      if (!this.active(p) || !p.authorized || revision !== this.relayRevision) return;
      p.pc.setConfiguration({ ...DIRECT, iceServers: [...iceServers, ...servers] });
      p.pc.restartIce();
      clearTimeout(p.renew);
      if (this.settings.relayProvider === 'cloudflare') {
        const refreshAt = this.cloudCredentials?.refreshAt ?? Date.now() + 60000;
        p.renew = window.setTimeout(() => { if (this.active(p)) void this.installRelay(p); }, Math.max(1000, refreshAt - Date.now() + 100));
      }
    } catch (e) {
      if (this.active(p) && revision === this.relayRevision) {
        this.report(e);
        if (p.authorized && this.settings.relayProvider === 'cloudflare') {
          clearTimeout(p.renew);
          p.renew = window.setTimeout(() => { if (this.active(p)) void this.installRelay(p); }, 30000);
        }
      }
    } finally {
      p.installing = false;
      if (this.active(p) && p.authorized && revision !== this.relayRevision) void this.installRelay(p);
    }
  }
  async testTurn(): Promise<boolean> {
    const servers = await this.servers();
    if (this.closed) return false;
    const pc = new RTCPeerConnection({ iceServers: servers, iceTransportPolicy: 'relay' });
    return new Promise<boolean>((resolve, reject) => {
      const finish = (value: boolean, error?: unknown) => {
        clearTimeout(timer);
        this.probes.delete(cancel);
        pc.onicecandidate = null;
        pc.close();
        if (error) reject(error); else resolve(value);
      };
      const cancel = () => finish(false);
      const timer = window.setTimeout(cancel, 12000);
      this.probes.add(cancel);
      pc.onicecandidate = ({ candidate }) => {
        if (!candidate) finish(false);
        else if (candidate.type === 'relay' || isRelayCandidate(candidate.candidate)) finish(true);
      };
      pc.createDataChannel('probe');
      void pc.setLocalDescription().catch(e => finish(false, e));
    });
  }
  private remove(id: string) {
    const p = this.peers.get(id);
    if (!p) return;
    this.peers.delete(id);
    clearTimeout(p.recovery);
    clearTimeout(p.renew);
    p.pc.ontrack = p.pc.onicecandidate = p.pc.onnegotiationneeded = p.pc.ondatachannel = null;
    p.pc.onconnectionstatechange = p.pc.oniceconnectionstatechange = null;
    this.chat.remove(id);
    p.pc.close();
    this.audio.detach(id);
  }
  close(withLeaveSound = false) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.levelTimer);
    clearInterval(this.statsTimer);
    window.removeEventListener('online', this.reconnect);
    for (const cancel of this.probes) cancel();
    for (const id of this.peers.keys()) this.remove(id);
    this.chat.close();
    this.audio.close(withLeaveSound);
    this.cloudCredentials = undefined;
  }
}
