import { type MeshSettings } from './types';

export const SCREEN_CHANNEL = 'meshchat-screen';
type ScreenMessage = { type: 'hello' } |
  { type: 'available'; share: string | null } |
  { type: 'watch'; share: string; active: boolean };

function preferScreenCodecs(slot: RTCRtpTransceiver) {
  const codecs = RTCRtpReceiver.getCapabilities?.('video')?.codecs;
  if (!codecs || !slot.setCodecPreferences) return;
  const compressed = codecs.filter(codec => /video\/(vp9|av1)/i.test(codec.mimeType));
  if (compressed.length) {
    try { slot.setCodecPreferences([...compressed, ...codecs.filter(codec => !compressed.includes(codec))]); }
    catch { /* The browser can negotiate its default codecs. */ }
  }
}

export function screenEncoding(
  settings: MeshSettings, source: MediaTrackSettings, viewers: number, uploadKbps?: number,
) {
  const measured = uploadKbps !== undefined && Number.isFinite(uploadKbps) && uploadKbps > 0;
  const budget = Math.floor((measured ? uploadKbps * 0.72 : 900) / Math.max(1, viewers));
  const kbps = settings.screenMode === 'manual'
    ? settings.screenBitrateKbps : Math.min(settings.screenBitrateKbps, Math.max(80, budget - (settings.screenAudio ? 48 : 0)));
  const resolution = settings.screenMode === 'manual' ? settings.screenResolution
    : Math.min(settings.screenResolution, kbps < 400 ? 480 : kbps < 1000 ? 720 : kbps < 3000 ? 1080 : 2160);
  const maxFramerate = settings.screenMode === 'manual' ? settings.screenFps
    : Math.min(settings.screenFps, kbps < 250 ? 5 : kbps < 550 ? 10 : kbps < 1400 ? 15 : kbps < 4000 ? 30 : 60);
  const scaleResolutionDownBy = Math.max(1, (source.height ?? resolution) / resolution, (source.width ?? resolution) / (resolution * 16 / 9));
  return { maxBitrate: kbps * 1000, maxFramerate, scaleResolutionDownBy };
}

interface ScreenPeer {
  pc: RTCPeerConnection;
  offerer: boolean;
  channel?: RTCDataChannel;
  video?: RTCRtpTransceiver;
  audio?: RTCRtpTransceiver;
  stream?: MediaStream;
  remoteShare: string | null;
  capable: boolean;
  watching: boolean;
  requested: boolean;
  busy: boolean;
  dirty: boolean;
}

export class ScreenShare {
  private peers = new Map<string, ScreenPeer>();
  private sharing: MediaStream | null = null;
  private shareId: string | null = null;
  private captureVersion = 0;
  private pending = false;
  private closed = false;
  private selected = new Set<string>();
  private upload?: number;
  private state: { local: MediaStream | null; remote: Record<string, MediaStream> } = { local: null, remote: {} };

  constructor(private settings: () => MeshSettings, private changed: () => void) {}

  get snapshot() { return this.state; }

  private publish() {
    if (this.closed) return;
    this.state = {
      local: this.sharing,
      remote: Object.fromEntries([...this.peers].flatMap(([id, peer]) =>
        peer.remoteShare && peer.stream ? [[id, peer.stream]] : [])),
    };
    this.changed();
  }

  addPeer(id: string, pc: RTCPeerConnection, offerer: boolean) {
    this.peers.set(id, { pc, offerer, remoteShare: null, capable: false, watching: false, requested: false, busy: false, dirty: false });
  }

  bind(id: string, channel: RTCDataChannel) {
    const peer = this.peers.get(id);
    if (!peer || peer.channel || !channel.ordered || channel.maxPacketLifeTime != null || channel.maxRetransmits != null) {
      channel.close();
      return;
    }
    peer.channel = channel;
    const opened = () => {
      this.send(peer, { type: 'hello' });
      this.send(peer, { type: 'available', share: this.shareId });
    };
    channel.onopen = opened;
    channel.onclose = () => {
      peer.channel = undefined;
      peer.remoteShare = null;
      peer.capable = peer.watching = peer.requested = false;
      this.updateSenders();
      this.publish();
    };
    channel.onmessage = ({ data }) => {
      if (typeof data !== 'string' || data.length > 150) return;
      let message: { type?: unknown; active?: unknown; share?: unknown } | null;
      try { message = JSON.parse(data); } catch { return; }
      if (!message) return;
      if (message.type === 'hello') {
        peer.capable = true;
        return;
      }
      if (!peer.capable) return;
      const { share, active } = message;
      if (message.type === 'available' && (share === null || typeof share === 'string' && /^[0-9a-f-]{36}$/.test(share)) &&
        peer.remoteShare !== share) {
        peer.remoteShare = share;
        peer.requested = false;
        if (peer.remoteShare) peer.stream ??= new MediaStream();
        this.syncSubscription(id, peer);
        this.publish();
      } else if (message.type === 'watch' && this.shareId && share === this.shareId && typeof active === 'boolean' && peer.watching !== active) {
        peer.watching = active;
        this.negotiated(id);
        this.updateSenders();
      }
    };
    if (channel.readyState === 'open') opened();
  }

  private send(peer: ScreenPeer, message: ScreenMessage) {
    if (peer.channel?.readyState !== 'open') return false;
    try { peer.channel.send(JSON.stringify(message)); return true; } catch { return false; }
  }

  // The initial offerer creates the extra media slots when this link gets its first viewer.
  negotiated(id: string) {
    const peer = this.peers.get(id);
    if (!peer || peer.pc.signalingState !== 'stable') return;
    if (peer.offerer && peer.capable && (peer.requested || peer.watching) && !peer.video) {
      peer.video = peer.pc.addTransceiver('video', { direction: 'sendrecv' });
      preferScreenCodecs(peer.video);
      peer.audio = peer.pc.addTransceiver('audio', { direction: 'sendrecv' });
    }
    this.updatePeer(peer);
  }

  prepareAnswer(id: string) {
    const peer = this.peers.get(id);
    if (!peer?.channel) return;
    const slots = peer.pc.getTransceivers();
    peer.video = slots.find(slot => slot.receiver.track.kind === 'video');
    peer.audio = slots.filter(slot => slot.receiver.track.kind === 'audio')[1];
    for (const slot of [peer.video, peer.audio]) if (slot) slot.direction = 'sendrecv';
  }

  receiveTrack(id: string, receiver: RTCRtpReceiver, track: MediaStreamTrack) {
    const peer = this.peers.get(id);
    if (!peer) return;
    if ('jitterBufferTarget' in receiver) {
      try { receiver.jitterBufferTarget = 180; } catch { /* Playback can use the browser default. */ }
    }
    peer.stream ??= new MediaStream();
    const stream = peer.stream;
    for (const previous of stream.getTracks()) if (previous.kind === track.kind) stream.removeTrack(previous);
    stream.addTrack(track);
    track.addEventListener('unmute', () => this.publish(), { once: true });
    track.addEventListener('ended', () => { stream.removeTrack(track); this.publish(); }, { once: true });
    if (peer.remoteShare) this.publish();
  }

  setViewers(ids: string[]) {
    this.selected = new Set(ids);
    for (const [id, peer] of this.peers) this.syncSubscription(id, peer);
  }

  private syncSubscription(id: string, peer: ScreenPeer) {
    if (!peer.remoteShare) return;
    const requested = this.selected.has(id);
    if (peer.requested !== requested && this.send(peer, { type: 'watch', share: peer.remoteShare, active: requested })) {
      peer.requested = requested;
      this.negotiated(id);
    }
  }

  async start() {
    if (this.closed || this.pending || this.sharing) return;
    const devices = navigator.mediaDevices;
    if (!devices?.getDisplayMedia) throw new Error('此浏览器无法发起屏幕共享。');
    const version = ++this.captureVersion;
    this.pending = true;
    try {
      const requestedAudio = this.settings().screenAudio;
      const stream = await devices.getDisplayMedia({ video: true, audio: requestedAudio });
      const video = stream.getVideoTracks()[0];
      if (this.closed || version !== this.captureVersion || !video || video.readyState === 'ended') {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      this.sharing = stream;
      this.shareId = crypto.randomUUID();
      video.addEventListener('ended', () => { if (this.sharing === stream) this.stop(); }, { once: true });
      this.configure();
      for (const peer of this.peers.values()) this.send(peer, { type: 'available', share: this.shareId });
      this.publish();
      return { audioMissing: requestedAudio && !stream.getAudioTracks().length };
    } finally { this.pending = false; }
  }

  configure() {
    const settings = this.settings();
    if (!settings.screenAudio) this.sharing?.getAudioTracks().forEach(track => track.stop());
    const video = this.sharing?.getVideoTracks()[0];
    if (video) {
      video.contentHint = settings.screenQuality === 'balanced' ? '' : settings.screenQuality;
      // The native source selector stays unrestricted. The capture and sender caps apply after selection.
      void video.applyConstraints({ frameRate: { max: settings.screenFps } }).catch(() => {});
    }
    this.updateSenders();
  }

  stop() {
    this.captureVersion++;
    const stream = this.sharing;
    if (!stream) return;
    this.sharing = null;
    this.shareId = null;
    for (const peer of this.peers.values()) {
      peer.watching = false;
      this.send(peer, { type: 'available', share: null });
    }
    stream.getTracks().forEach(track => track.stop());
    this.updateSenders();
    this.publish();
  }

  measure(upload?: number) {
    this.upload = upload;
    if (this.sharing) this.updateSenders();
  }

  private updateSenders() { for (const peer of this.peers.values()) this.updatePeer(peer); }

  private updatePeer(peer: ScreenPeer) {
    peer.dirty = true;
    if (peer.busy || this.closed) return;
    peer.busy = true;
    void (async () => {
      while (peer.dirty && !this.closed && peer.pc.signalingState !== 'closed') {
        peer.dirty = false;
        const stream = peer.watching ? this.sharing : null;
        const video = stream?.getVideoTracks()[0] ?? null;
        const audio = this.settings().screenAudio ? stream?.getAudioTracks().find(track => track.readyState === 'live') ?? null : null;
        try {
          await Promise.all([this.replace(peer.audio, audio), this.replace(peer.video, video)]);
          if (video && peer.video?.sender.track === video) await this.limit(peer.video.sender, video);
          if (audio && peer.audio?.sender.track === audio) {
            const params = peer.audio.sender.getParameters();
            if (params.encodings?.some(encoding => encoding.maxBitrate !== 48000)) {
              for (const encoding of params.encodings) encoding.maxBitrate = 48000;
              await peer.audio.sender.setParameters(params);
            }
          }
        } catch { /* Negotiation or ICE might be transitioning. Reapply on the next state or stats update. */ }
      }
    })().finally(() => { peer.busy = false; });
  }

  private async replace(slot: RTCRtpTransceiver | undefined, track: MediaStreamTrack | null) {
    if (!slot || slot.sender.track === track || (track && slot.currentDirection !== 'sendrecv' && slot.currentDirection !== 'sendonly')) return;
    await slot.sender.replaceTrack(track);
  }

  private async limit(sender: RTCRtpSender, video: MediaStreamTrack) {
    const params = sender.getParameters();
    if (!params.encodings?.length) return;
    const settings = this.settings();
    const viewers = [...this.peers.values()].filter(peer => peer.watching).length;
    const caps = screenEncoding(settings, video.getSettings(), viewers, this.upload);
    const preference = settings.screenQuality === 'detail' ? 'maintain-resolution'
      : settings.screenQuality === 'motion' ? 'maintain-framerate' : 'balanced';
    if (params.degradationPreference === preference && params.encodings.every(encoding =>
      encoding.maxBitrate === caps.maxBitrate && encoding.maxFramerate === caps.maxFramerate &&
      encoding.scaleResolutionDownBy === caps.scaleResolutionDownBy)) return;
    for (const encoding of params.encodings) Object.assign(encoding, caps);
    params.degradationPreference = preference;
    await sender.setParameters(params);
  }

  remove(id: string) {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    this.selected.delete(id);
    if (peer.channel) {
      peer.channel.onopen = peer.channel.onclose = peer.channel.onmessage = null;
      peer.channel.close();
    }
    this.updateSenders();
    if (peer.remoteShare) this.publish();
  }

  close() {
    this.stop();
    this.closed = true;
    for (const id of this.peers.keys()) this.remove(id);
  }
}
