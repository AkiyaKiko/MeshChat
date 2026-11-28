import type { MeshSettings } from './types';

type SinkContext = AudioContext & { setSinkId?: (id: string) => Promise<void> };
const membershipTones = { join: [523.25, 783.99], leave: [659.25, 440] };
interface RemoteAudio {
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  gain: GainNode;
  element: HTMLAudioElement;
}

function level(analyser: AnalyserNode | undefined, samples: Uint8Array<ArrayBuffer>) {
  if (!analyser) return 0;
  analyser.getByteTimeDomainData(samples);
  let energy = 0;
  for (const sample of samples) energy += ((sample - 128) / 128) ** 2;
  return Math.min(1, Math.round(Math.sqrt(energy / samples.length) * 400) / 100);
}

function unit(value: number) {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
}

export class RoomAudio {
  private context?: SinkContext;
  private output?: GainNode;
  private sink?: HTMLAudioElement;
  private input?: MediaStream;
  private source?: MediaStreamAudioSourceNode;
  private gain?: GainNode;
  private analyser?: AnalyserNode;
  private destination?: MediaStreamAudioDestinationNode;
  private remotes = new Map<string, RemoteAudio>();
  private volumes = new Map<string, number>();
  private samples = new Uint8Array(512);
  private generation = 0;
  private requestedMute = false;
  private pushActive = false;
  private closed = false;
  private nextCueAt = 0;
  deafened = false;

  constructor(private settings: MeshSettings, private changed: () => void) {
    document.addEventListener('pointerdown', this.resume);
    document.addEventListener('keydown', this.resume);
    window.addEventListener('blur', this.releasePush);
  }

  get track() { return this.destination?.stream.getAudioTracks()[0] ?? null; }
  get ready() { return this.input?.getAudioTracks()[0]?.readyState === 'live'; }
  get muted() { return !this.ready || this.requestedMute || (this.settings.pushToTalk && !this.pushActive); }
  get inputLevel() { return this.muted ? 0 : level(this.analyser, this.samples); }
  isSpeaking(id: string) { return level(this.remotes.get(id)?.analyser, this.samples) >= 0.055; }

  private resume = () => {
    if (this.context?.state === 'suspended') void this.context.resume().catch(() => {});
    if (this.sink?.paused) void this.sink.play().catch(() => {});
  };
  private releasePush = () => this.setPushActive(false);

  private graph() {
    if (this.context) return this.context;
    const ctx = new AudioContext() as SinkContext;
    this.context = ctx;
    this.output = ctx.createGain();
    this.output.gain.value = this.deafened ? 0 : unit(this.settings.outputVolume);
    if (!ctx.setSinkId && 'setSinkId' in HTMLMediaElement.prototype) {
      const sinkNode = ctx.createMediaStreamDestination();
      this.output.connect(sinkNode);
      this.sink = new Audio();
      this.sink.autoplay = true;
      this.sink.srcObject = sinkNode.stream;
    } else {
      this.output.connect(ctx.destination);
    }
    if (this.settings.outputDevice) void this.selectOutput(this.settings.outputDevice).catch(() => {});
    this.resume();
    return ctx;
  }

  private async selectOutput(id: string) {
    if (this.context?.setSinkId) await this.context.setSinkId(id);
    else if (this.sink?.setSinkId) await this.sink.setSinkId(id);
  }

  async capture() {
    const current = ++this.generation;
    const media = navigator.mediaDevices;
    if (!media?.getUserMedia) throw new Error('浏览器无法使用麦克风，请通过 HTTPS 或 localhost 访问。');
    const supported = media.getSupportedConstraints();
    const constraints: MediaTrackConstraints = { channelCount: { ideal: 1 } };
    if (this.settings.inputDevice) constraints.deviceId = { exact: this.settings.inputDevice };
    for (const key of ['echoCancellation', 'noiseSuppression', 'autoGainControl'] as const) {
      if (supported[key]) constraints[key] = { ideal: this.settings[key] };
    }
    const ctx = this.graph();
    this.resume();
    const input = await media.getUserMedia({ audio: constraints });
    if (this.closed || current !== this.generation) {
      input.getTracks().forEach(t => t.stop());
      return;
    }
    this.releaseInput();
    this.input = input;
    const physicalTrack = input.getAudioTracks()[0];
    physicalTrack.onended = () => {
      this.applyMute();
      this.changed();
    };
    this.source = ctx.createMediaStreamSource(input);
    // Keep a stable outbound track across input-device changes.
    this.destination ??= ctx.createMediaStreamDestination();
    this.gain = ctx.createGain();
    this.gain.gain.value = unit(this.settings.inputVolume);
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = this.samples.length;
    this.source.connect(this.gain);
    this.gain.connect(this.analyser);
    this.gain.connect(this.destination);
    this.applyMute();
    this.changed();
  }

  private applyMute() {
    const track = this.track;
    if (track) track.enabled = !this.muted;
    for (const t of this.input?.getTracks() ?? []) t.enabled = !this.muted;
  }
  setMuted(value: boolean) {
    this.requestedMute = value;
    this.applyMute();
    this.changed();
  }
  setPushActive(value: boolean) {
    if (this.pushActive === value) return;
    this.pushActive = value;
    this.applyMute();
    this.changed();
  }
  setDeafened(value: boolean) {
    this.deafened = value;
    if (this.output) this.output.gain.value = value ? 0 : unit(this.settings.outputVolume);
    this.changed();
  }

  playMembershipSound(event: keyof typeof membershipTones) {
    return this.settings.membershipSounds ? this.playCue(membershipTones[event]) : 0;
  }
  playMessageSound() {
    if (this.settings.messageSoundEnabled) this.playCue([880]);
  }
  private playCue(frequencies: number[]) {
    const { context, output } = this;
    if (this.deafened || !unit(this.settings.outputVolume) || !output || context?.state !== 'running') return 0;
    const start = Math.max(context.currentTime, this.nextCueAt);
    // Keep rapid room changes from queuing sounds long after they occurred.
    if (start - context.currentTime > 0.4) return 0;
    for (const [index, frequency] of frequencies.entries()) {
      const at = start + index * 0.105;
      const tone = context.createOscillator();
      const envelope = context.createGain();
      tone.type = 'triangle';
      tone.frequency.setValueAtTime(frequency, at);
      envelope.gain.setValueAtTime(0.001, at);
      envelope.gain.exponentialRampToValueAtTime(0.115, at + 0.012);
      envelope.gain.exponentialRampToValueAtTime(0.001, at + 0.12);
      tone.connect(envelope).connect(output);
      tone.onended = () => { tone.disconnect(); envelope.disconnect(); };
      tone.start(at);
      tone.stop(at + 0.12);
    }
    this.nextCueAt = start + (frequencies.length - 1) * 0.105 + 0.14;
    return Math.ceil((this.nextCueAt - context.currentTime) * 1000);
  }
  peerVolume(id: string) { return this.volumes.get(id) ?? 1; }
  setPeerVolume(id: string, value: number) {
    this.volumes.set(id, unit(value));
    const remote = this.remotes.get(id);
    if (remote) remote.gain.gain.value = unit(value);
  }

  async configure(settings: MeshSettings) {
    const previous = this.settings;
    this.settings = settings;
    if (this.gain) this.gain.gain.value = unit(settings.inputVolume);
    this.setDeafened(this.deafened);
    this.applyMute();
    if (this.context && previous.outputDevice !== settings.outputDevice) await this.selectOutput(settings.outputDevice);
    if (this.ready && (['inputDevice', 'noiseSuppression', 'autoGainControl', 'echoCancellation'] as const)
      .some(key => previous[key] !== settings[key])) await this.capture();
  }

  attach(id: string, track: MediaStreamTrack) {
    this.detach(id);
    const ctx = this.graph();
    const stream = new MediaStream([track]);
    const element = new Audio();
    element.muted = true;
    element.autoplay = true;
    element.srcObject = stream;
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = this.samples.length;
    const gain = ctx.createGain();
    gain.gain.value = this.volumes.get(id) ?? 1;
    source.connect(analyser);
    analyser.connect(gain);
    gain.connect(this.output!);
    this.remotes.set(id, { source, analyser, gain, element });
    this.resume();
  }
  detach(id: string) {
    const remote = this.remotes.get(id);
    if (!remote) return;
    remote.source.disconnect();
    remote.analyser.disconnect();
    remote.gain.disconnect();
    remote.element.pause();
    remote.element.srcObject = null;
    this.remotes.delete(id);
  }
  private releaseInput() {
    this.source?.disconnect();
    this.gain?.disconnect();
    this.analyser?.disconnect();
    for (const track of this.input?.getTracks() ?? []) {
      track.onended = null;
      track.stop();
    }
  }
  close(withLeaveSound = false) {
    const leaveSoundMs = withLeaveSound ? this.playMembershipSound('leave') : 0;
    this.closed = true;
    this.generation++;
    this.releaseInput();
    this.destination?.stream.getTracks().forEach(t => t.stop());
    for (const id of this.remotes.keys()) this.detach(id);
    this.volumes.clear();
    document.removeEventListener('pointerdown', this.resume);
    document.removeEventListener('keydown', this.resume);
    window.removeEventListener('blur', this.releasePush);
    const releaseOutput = () => {
      if (this.sink) {
        this.sink.pause();
        this.sink.srcObject = null;
      }
      if (this.context && this.context.state !== 'closed') void this.context.close().catch(() => {});
    };
    // Microphone and peers are released immediately. Keep only the local output for the chime.
    if (leaveSoundMs) window.setTimeout(releaseOutput, leaveSoundMs);
    else releaseOutput();
  }
}
