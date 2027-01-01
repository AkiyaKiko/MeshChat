import { audioEffects, type AudioDiagnostics, type AudioProcessingIssue, type AudioProcessingMode, type GateDiagnostics, type MeshSettings, type PeerGain } from './types';
import { DenoiseError, DenoiseNode, RNNOISE_SAMPLE_RATE } from './denoise';
import { rmsToDbfs, signalRms, VoiceActivityDetector } from './voiceActivity';
import { logger, type DebugDetails } from '../state/debug';
import { connectCaptionTap, loadCaptionTap } from './captionAudio';
import { automaticGain, manualGain, smoothGain } from './gain';

type SinkContext = AudioContext & { setSinkId?: (id: string) => Promise<void> };
const membershipTones = { join: [523.25, 783.99], leave: [659.25, 440] };
interface RemoteAudio {
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  activity: VoiceActivityDetector;
  gain: GainNode;
  element: HTMLAudioElement;
  tap?: () => void;
}

function readRms(analyser: AnalyserNode | undefined, samples: Float32Array<ArrayBuffer>) {
  if (!analyser) return 0;
  analyser.getFloatTimeDomainData(samples);
  return signalRms(samples);
}

export class RoomAudio {
  private context?: SinkContext;
  private output?: GainNode;
  private playback?: AudioNode;
  private monitor?: GainNode;
  private monitoring = false;
  private sink?: HTMLAudioElement;
  private input?: MediaStream;
  private source?: MediaStreamAudioSourceNode;
  private rawInput?: AnalyserNode;
  private inputGain?: GainNode;
  private gain?: GainNode;
  private analyser?: AnalyserNode;
  private destination?: MediaStreamAudioDestinationNode;
  private remotes = new Map<string, RemoteAudio>();
  private volumes = new Map<string, PeerGain>();
  private samples = new Float32Array(512);
  private inputActivity = new VoiceActivityDetector();
  private captureRequest?: AbortController;
  private enhancer?: DenoiseNode;
  private gate?: AudioWorkletNode;
  private gateLoading?: Promise<void>;
  private gateAttempted = false;
  private nextMeterLog = 0;
  private captionContext?: AudioContext;
  private captionModuleReady = false;
  /** Participant id of the local microphone, used to label the speaker's own caption line. */
  captionSelfId: string | null = null;
  private captionSelfTap?: () => void;
  private captionSink: ((id: string, samples: Float32Array) => void) | null = null;
  private processing: AudioDiagnostics = { mode: 'standard', status: 'standard', rnnoise: false, rms: 0, peak: 0, clipping: false };
  private requestedMute = false;
  private pushActive = false;
  private closed = false;
  private nextCueAt = 0;
  deafened = false;

  constructor(private settings: MeshSettings, private changed: () => void,
    private trouble: (reason: AudioProcessingIssue, details?: DebugDetails) => void = () => {},
    private gateTrouble: () => void = () => {}, private trackChanged: () => void = () => {}) {
    document.addEventListener('pointerdown', this.resume);
    document.addEventListener('keydown', this.resume);
    window.addEventListener('blur', this.releasePush);
  }

  get track() { return this.destination?.stream.getAudioTracks()[0] ?? null; }
  get ready() { return this.input?.getAudioTracks()[0]?.readyState === 'live'; }
  get muted() { return !this.ready || this.requestedMute || (this.settings.pushToTalk && !this.pushActive); }
  get selfSpeaking() { return !this.muted && this.inputActivity.speaking; }
  get diagnostics() { return { ...this.processing, sampleRate: this.context?.sampleRate }; }
  sampleInput(now: number) {
    if (this.muted && !this.monitoring) { this.inputActivity.reset(); return 0; }
    if (this.settings.inputGainMode === 'auto' && this.inputGain) {
      const raw = readRms(this.rawInput, this.samples);
      const next = automaticGain(raw, this.samples);
      smoothGain(this.inputGain, next, next < this.inputGain.gain.value ? 0.02 : 0.25);
    }
    const rms = readRms(this.analyser, this.samples);
    let peak = 0;
    for (const sample of this.samples) if (Number.isFinite(sample)) peak = Math.max(peak, Math.abs(sample));
    this.processing.rms = rms;
    this.processing.peak = peak;
    this.processing.clipping = this.processing.peak >= 0.999;
    if (this.muted) this.inputActivity.reset();
    else this.inputActivity.update(rmsToDbfs(rms), now);
    if (now >= this.nextMeterLog) {
      this.nextMeterLog = now + 2500;
      logger.debug('audio', 'Microphone meter', { rms, peak: this.processing.peak, clipping: this.processing.clipping });
    }
    return Math.min(1, rms * 4);
  }
  isSpeaking(id: string, now: number) {
    const remote = this.remotes.get(id);
    if (!remote) return false;
    const rms = readRms(remote.analyser, this.samples);
    const override = this.volumes.get(id);
    if (override === 'auto' || (override === undefined && this.settings.outputGainMode === 'auto')) {
      const next = automaticGain(rms, this.samples);
      smoothGain(remote.gain, next, next < remote.gain.gain.value ? 0.02 : 0.25);
    }
    const dbfs = rmsToDbfs(rms);
    return remote.activity.update(dbfs, now);
  }

  private resume = () => {
    if (this.context?.state === 'suspended') void this.context.resume().catch(() => {});
    if (this.sink?.paused) void this.sink.play().catch(() => {});
  };
  private releasePush = () => this.setPushActive(false);

  private graph() {
    if (this.context) return this.context;
    let ctx: SinkContext;
    // Keep one destination/track across mode changes. The browser converts mic and playback rates.
    try { ctx = new AudioContext({ sampleRate: RNNOISE_SAMPLE_RATE }) as SinkContext; }
    catch { ctx = new AudioContext() as SinkContext; }
    this.context = ctx;
    logger.info('audio', 'AudioContext created', { sampleRate: ctx.sampleRate });
    this.output = ctx.createGain();
    this.output.gain.value = this.deafened ? 0 : 1;
    if (!ctx.setSinkId && 'setSinkId' in HTMLMediaElement.prototype) {
      const sinkNode = ctx.createMediaStreamDestination();
      this.playback = sinkNode;
      this.sink = new Audio();
      this.sink.autoplay = true;
      this.sink.srcObject = sinkNode.stream;
    } else this.playback = ctx.destination;
    this.output.connect(this.playback);
    if (this.settings.outputDevice) void this.selectOutput(this.settings.outputDevice).catch(() => {});
    this.resume();
    return ctx;
  }

  private async selectOutput(id: string) {
    if (this.context?.setSinkId) await this.context.setSinkId(id);
    else if (this.sink?.setSinkId) await this.sink.setSinkId(id);
  }

  async capture(mode = this.settings.audioProcessingMode, issue?: AudioProcessingIssue) {
    if (this.closed) return;
    this.captureRequest?.abort();
    const operation = new AbortController();
    const { signal } = operation;
    this.captureRequest = operation;
    const settings = this.settings;
    let staged: DenoiseNode | undefined;
    try {
      const ctx = this.graph();
      this.resume();
      if (mode === 'enhanced') {
        this.processing = { ...this.processing, status: 'loading', issue: undefined };
        this.changed();
        try {
          staged = this.enhancer?.healthy ? this.enhancer : await DenoiseNode.create(ctx, signal, (reason, details) => {
            if (this.enhancer && this.enhancer === staged) this.recover(reason, details);
          });
          if (signal.aborted) return;
          await this.openInput(ctx, settings, 'enhanced', signal, staged);
          return;
        } catch (error) {
          if (signal.aborted) return;
          issue = error instanceof DenoiseError ? error.reason : 'initialization';
          if (staged && staged !== this.enhancer) { staged.dispose(); staged = undefined; }
          this.reportFallback(issue, error instanceof DenoiseError ? error.details : undefined);
        }
      }
      await this.openInput(ctx, settings, 'standard', signal, undefined, issue);
    } finally {
      if (staged && staged !== this.enhancer) staged.dispose();
      if (this.captureRequest === operation) this.captureRequest = undefined;
    }
  }

  private reportFallback(issue: AudioProcessingIssue, details?: DebugDetails) {
    const unavailable = ['sample-rate', 'worklet-unsupported', 'native-ns', 'wasm'].includes(issue);
    this.processing = { ...this.processing, status: unavailable ? 'unavailable' : 'fallback', issue };
    this.changed();
    if (details) this.trouble(issue, details);
    else this.trouble(issue);
  }

  private recover(issue: AudioProcessingIssue, details?: DebugDetails) {
    const resetContext = this.context?.state === 'closed';
    this.releaseInput();
    this.processing = { ...this.processing, mode: 'standard', rnnoise: false, effects: undefined, track: undefined };
    this.applyMute();
    this.reportFallback(issue, details);
    if (resetContext) {
      logger.warn('audio', 'AudioContext closed unexpectedly');
      const remotes = [...this.remotes].map(([id, remote]) => [id, (remote.element.srcObject as MediaStream).getAudioTracks()[0]] as const);
      for (const [id] of remotes) this.detach(id);
      this.disposeGate();
      this.gateAttempted = false;
      this.destination?.stream.getTracks().forEach(track => track.stop());
      this.sink?.pause();
      if (this.sink) this.sink.srcObject = null;
      this.context = this.playback = this.output = this.monitor = this.destination = this.sink = undefined;
      for (const [id, track] of remotes) if (track) this.attach(id, track);
    }
    void this.capture('standard', issue).then(() => { if (resetContext && !this.closed) this.trackChanged(); })
      .catch(() => this.trouble('capture'));
  }

  private async openInput(ctx: AudioContext, settings: MeshSettings, mode: AudioProcessingMode, signal: AbortSignal,
    enhancer?: DenoiseNode, issue?: AudioProcessingIssue) {
    const media = navigator.mediaDevices;
    if (!media?.getUserMedia) throw new Error('浏览器无法使用麦克风，请通过 HTTPS 或 localhost 访问。');
    const supported = media.getSupportedConstraints();
    if (mode === 'enhanced' && !supported.noiseSuppression) throw new DenoiseError('native-ns');
    const constraints: MediaTrackConstraints = { channelCount: { ideal: 1 } };
    const requested = { echoCancellation: settings.echoCancellation, autoGainControl: settings.autoGainControl,
      noiseSuppression: mode === 'standard' && settings.noiseSuppression };
    if (settings.inputDevice) constraints.deviceId = { exact: settings.inputDevice };
    for (const key of audioEffects) {
      if (supported[key]) constraints[key] = { ideal: requested[key] };
    }
    if (mode === 'enhanced') constraints.noiseSuppression = { exact: false };
    logger.debug('audio', 'Requesting microphone capture', { mode, deviceSelected: Boolean(settings.inputDevice),
      aec: requested.echoCancellation, ns: requested.noiseSuppression, agc: requested.autoGainControl });
    let input: MediaStream;
    try { input = await media.getUserMedia({ audio: constraints }); }
    catch (error) {
      if (signal.aborted) return;
      if (mode === 'enhanced') {
        const constraint = error instanceof DOMException && error.name === 'OverconstrainedError';
        throw new DenoiseError(constraint ? 'native-ns' : 'capture');
      }
      throw error;
    }
    let committed = false;
    try {
      if (signal.aborted) return;
      const physicalTrack = input.getAudioTracks()[0];
      const actual: MediaTrackSettings & { latency?: number } = physicalTrack.getSettings?.() ?? {};
      const { sampleRate, channelCount, sampleSize, latency } = actual;
      let capabilities: MediaTrackCapabilities = {};
      try { capabilities = physicalTrack.getCapabilities?.() ?? {}; } catch { /* Older browsers may omit capabilities. */ }
      if (mode === 'enhanced' && actual.noiseSuppression !== false) throw new DenoiseError('native-ns');
      if (enhancer && !enhancer.healthy) throw new DenoiseError(enhancer.failureReason ?? 'runtime');
      const effects = {} as NonNullable<AudioDiagnostics['effects']>;
      for (const key of audioEffects) {
        const values = capabilities[key];
        const applied = actual[key];
        effects[key] = { requested: requested[key], supported: Boolean(supported[key] &&
          (!Array.isArray(values) || values.some(value => value === requested[key] || (requested[key] && typeof value === 'string')))),
        applied: typeof applied === 'boolean' ? applied : typeof applied === 'string' ? true : undefined };
      }
      await this.refreshGate();
      if (signal.aborted) return;
      this.replaceInput(ctx, input, physicalTrack, enhancer);
      committed = true;
      this.processing = {
        ...this.processing, mode, rnnoise: Boolean(enhancer), issue,
        status: issue ? this.processing.status : mode === 'enhanced' ? 'active' : 'standard',
        effects, track: { sampleRate, channelCount, sampleSize, latency },
      };
      this.applyMute();
      this.changed();
      logger.info('audio', 'Microphone chain active', { mode, sampleRate, channelCount, sampleSize, latency,
        aec: effects.echoCancellation.applied, ns: effects.noiseSuppression.applied, agc: effects.autoGainControl.applied });
    } finally {
      if (!committed) input.getTracks().forEach(t => t.stop());
    }
  }

  private replaceInput(ctx: AudioContext, input: MediaStream, physicalTrack: MediaStreamTrack, enhancer?: DenoiseNode) {
    const source = ctx.createMediaStreamSource(input);
    const rawInput = ctx.createAnalyser();
    const inputGain = ctx.createGain();
    const gain = ctx.createGain();
    const analyser = ctx.createAnalyser();
    this.destination ??= ctx.createMediaStreamDestination();
    // Disconnect the previous input before connecting the new one to the shared outbound track.
    this.releaseInput(enhancer);
    this.input = input;
    physicalTrack.onended = () => {
      this.applyMute();
      this.changed();
    };
    this.source = source;
    this.rawInput = rawInput;
    this.inputGain = inputGain;
    this.gain = gain;
    this.analyser = analyser;
    this.enhancer = enhancer;
    inputGain.gain.value = this.settings.inputGainMode === 'auto' ? 1 : manualGain(this.settings.inputVolume);
    rawInput.fftSize = this.samples.length;
    analyser.fftSize = this.samples.length;
    source.connect(rawInput).connect(inputGain);
    if (enhancer) inputGain.connect(enhancer.node);
    const processed = enhancer?.node ?? inputGain;
    processed.connect(analyser);
    if (this.gate) processed.connect(this.gate).connect(gain);
    else processed.connect(gain);
    gain.connect(this.destination);
    if (this.captionSink) this.tapCaptionSelf(ctx, processed);
    if (this.monitoring) {
      const monitor = this.localMonitor(ctx);
      if (monitor) gain.connect(monitor);
    }
  }

  private applyMute() {
    const muted = this.muted;
    if (muted) this.resetInputMeter();
    const track = this.track;
    if (track) track.enabled = !muted;
    for (const t of this.input?.getTracks() ?? []) t.enabled = !muted || this.monitoring;
    if (muted) this.releaseCaptionSelf();
    else if (this.captionSink && this.context && this.inputGain) this.tapCaptionSelf(this.context, this.enhancer?.node ?? this.inputGain);
  }

  setMonitor(enabled: boolean) {
    if (enabled === this.monitoring) return true;
    if (enabled) {
      if (!this.context || !this.playback || !this.gain || !this.ready) return false;
      const monitor = this.localMonitor(this.context);
      if (!monitor) return false;
      this.gain.connect(monitor);
      this.resume();
    } else if (this.monitor) this.gain?.disconnect(this.monitor);
    this.monitoring = enabled;
    this.applyMute();
    logger.info('audio', 'Local microphone monitor', { enabled });
    return true;
  }

  private localMonitor(context: AudioContext) {
    if (!this.playback) return;
    if (!this.monitor) {
      this.monitor = context.createGain();
      this.monitor.gain.value = this.previewVolume * 0.5;
      this.monitor.connect(this.playback);
    }
    return this.monitor;
  }

  calibrateGate() {
    if (!this.ready || (this.muted && !this.monitoring) || this.settings.noiseGateMode !== 'auto' || !this.gate) return false;
    this.gate.port.postMessage({ type: 'calibrate' });
    logger.info('audio', 'Noise gate calibration requested');
    return true;
  }

  private async refreshGate() {
    if (!this.context || this.closed) return;
    if (!this.gate && !this.gateAttempted && this.settings.noiseGateMode !== 'off') {
      this.gateAttempted = true;
      const context = this.context;
      this.gateLoading = (async () => {
        let timer: number | undefined;
        try {
          if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') throw new Error();
          const { default: url } = await import('./noiseGate.worklet.ts?worker&url');
          await Promise.race([context.audioWorklet.addModule(url), new Promise<never>((_, reject) => { timer = window.setTimeout(reject, 7000); })]);
          if (this.closed) return;
          const node = new AudioWorkletNode(context, 'meshchat-noise-gate', {
            numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1],
          });
          this.gate = node;
          node.port.onmessage = ({ data }: MessageEvent<GateDiagnostics>) => {
            const before = this.processing.gate;
            if (before?.open !== data.open) logger.debug('audio', 'Noise gate state changed', { open: data.open });
            this.processing.gate = data;
            this.changed();
          };
          node.onprocessorerror = () => {
            const processed = this.enhancer?.node ?? this.inputGain;
            if (processed && this.gain) { processed.disconnect(node); processed.connect(this.gain); }
            this.disposeGate();
            this.gateTrouble();
            this.changed();
          };
          const processed = this.enhancer?.node ?? this.inputGain;
          if (processed && this.gain) { processed.disconnect(this.gain); processed.connect(node).connect(this.gain); }
        } catch {
          if (!this.closed && this.settings.noiseGateMode !== 'off') this.gateTrouble();
        } finally { window.clearTimeout(timer); }
      })();
    }
    await this.gateLoading;
    this.gate?.port.postMessage({ type: 'settings', mode: this.settings.noiseGateMode, threshold: this.settings.noiseGateThresholdDbfs });
  }

  private disposeGate() {
    if (!this.gate) return;
    this.gate.onprocessorerror = null;
    this.gate.port.onmessage = null;
    this.gate.port.postMessage({ type: 'dispose' });
    this.gate.port.close();
    this.gate.disconnect();
    this.gate = undefined;
    this.processing.gate = undefined;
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
    if (this.output) this.output.gain.value = value ? 0 : 1;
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
    const volume = this.previewVolume;
    if (this.deafened || !volume || !output || context?.state !== 'running') return 0;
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
      envelope.gain.exponentialRampToValueAtTime(0.115 * volume, at + 0.012);
      envelope.gain.exponentialRampToValueAtTime(0.001, at + 0.12);
      tone.connect(envelope).connect(output);
      tone.onended = () => { tone.disconnect(); envelope.disconnect(); };
      tone.start(at);
      tone.stop(at + 0.12);
    }
    this.nextCueAt = start + (frequencies.length - 1) * 0.105 + 0.14;
    return Math.ceil((this.nextCueAt - context.currentTime) * 1000);
  }
  private get previewVolume() {
    return this.settings.outputGainMode === 'auto' ? 1 : manualGain(this.settings.outputVolume);
  }

  peerVolume(id: string) { return this.volumes.get(id); }
  private initialPeerGain(id: string) {
    const override = this.volumes.get(id);
    return override === 'auto' ? 1 : override ?? this.previewVolume;
  }

  setPeerVolume(id: string, value: PeerGain | undefined) {
    if (value === undefined) this.volumes.delete(id);
    else this.volumes.set(id, value === 'auto' ? value : manualGain(value));
    const remote = this.remotes.get(id);
    if (remote) smoothGain(remote.gain, this.initialPeerGain(id));
  }

  async configure(settings: MeshSettings) {
    const previous = this.settings;
    this.settings = settings;
    if (this.inputGain && (settings.inputGainMode === 'manual' || previous.inputGainMode !== settings.inputGainMode)) {
      smoothGain(this.inputGain, settings.inputGainMode === 'auto' ? 1 : manualGain(settings.inputVolume));
    }
    if (this.monitor) smoothGain(this.monitor, this.previewVolume * 0.5);
    for (const [id, remote] of this.remotes) {
      if (!this.volumes.has(id) && (settings.outputGainMode === 'manual' || previous.outputGainMode !== settings.outputGainMode)) {
        smoothGain(remote.gain, this.previewVolume);
      }
    }
    this.setDeafened(this.deafened);
    this.applyMute();
    if (this.context && previous.outputDevice !== settings.outputDevice) await this.selectOutput(settings.outputDevice);
    if (previous.noiseGateMode !== settings.noiseGateMode || previous.noiseGateThresholdDbfs !== settings.noiseGateThresholdDbfs) {
      if (settings.noiseGateMode === 'off') this.gateAttempted = false;
      await this.refreshGate();
    }
    const modeChanged = previous.audioProcessingMode !== settings.audioProcessingMode;
    const captureChanged = (['inputDevice', ...audioEffects] as const).some(key => previous[key] !== settings[key]);
    if ((this.ready || this.captureRequest) && (modeChanged || captureChanged)) {
      const retry = modeChanged || this.processing.status === 'loading' || !this.processing.issue;
      await this.capture(retry ? settings.audioProcessingMode : 'standard', retry ? undefined : this.processing.issue);
    }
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
    gain.gain.value = this.initialPeerGain(id);
    source.connect(analyser);
    analyser.connect(gain);
    gain.connect(this.output!);
    const remote: RemoteAudio = { source, analyser, activity: new VoiceActivityDetector(), gain, element };
    if (this.captionSink) this.tapCaption(ctx, id, source, remote);
    this.remotes.set(id, remote);
    this.resume();
  }
  detach(id: string) {
    const remote = this.remotes.get(id);
    if (!remote) return;
    remote.tap?.();
    remote.source.disconnect();
    remote.analyser.disconnect();
    remote.gain.disconnect();
    remote.element.pause();
    remote.element.srcObject = null;
    this.remotes.delete(id);
  }

  /** Live-caption audio taps: 16 kHz mono PCM per speaker, fed to the tinyasr worker. */
  setCaptionSink(sink: ((id: string, samples: Float32Array) => void) | null) {
    this.captionSink = sink;
    if (!sink) {
      this.releaseCaptionSelf();
      for (const remote of this.remotes.values()) {
        remote.tap?.();
        remote.tap = undefined;
      }
      return;
    }
    const ctx = this.graph();
    if (this.captionContext !== ctx) {
      this.captionContext = ctx;
      this.captionModuleReady = false;
    }
    void loadCaptionTap(ctx).then(() => {
      if (this.closed || this.context !== ctx || !this.captionSink) return;
      this.captionModuleReady = true;
      for (const [id, remote] of this.remotes) this.tapCaption(ctx, id, remote.source, remote);
      if (this.inputGain) this.tapCaptionSelf(ctx, this.enhancer?.node ?? this.inputGain);
    }).catch(() => {
      logger.warn('audio', 'Caption tap worklet unavailable');
    });
  }
  private tapCaption(ctx: AudioContext, id: string, source: MediaStreamAudioSourceNode, remote: RemoteAudio) {
    if (!this.captionModuleReady || this.captionContext !== ctx || remote.tap) return;
    remote.tap = connectCaptionTap(ctx, source, samples => this.captionSink?.(id, samples));
  }
  private tapCaptionSelf(ctx: AudioContext, source: AudioNode) {
    if (this.muted || !this.captionModuleReady || this.captionContext !== ctx || this.captionSelfTap || !this.captionSelfId) return;
    const id = this.captionSelfId;
    this.captionSelfTap = connectCaptionTap(ctx, source, samples => {
      if (!this.muted) this.captionSink?.(id, samples);
    });
  }
  private releaseCaptionSelf() {
    this.captionSelfTap?.();
    this.captionSelfTap = undefined;
  }
  private resetInputMeter() {
    this.inputActivity.reset();
    this.processing.rms = this.processing.peak = 0;
    this.processing.clipping = false;
  }
  private releaseInput(reuse?: DenoiseNode) {
    this.resetInputMeter();
    this.releaseCaptionSelf();
    this.source?.disconnect();
    this.rawInput?.disconnect();
    this.inputGain?.disconnect();
    this.gain?.disconnect();
    this.analyser?.disconnect();
    this.gate?.disconnect();
    if (this.enhancer === reuse) reuse?.node.disconnect();
    else this.enhancer?.dispose();
    this.enhancer = undefined;
    for (const track of this.input?.getTracks() ?? []) {
      track.onended = null;
      track.stop();
    }
    this.input = this.source = this.gain = this.analyser = undefined;
    this.rawInput = this.inputGain = undefined;
  }
  close(withLeaveSound = false) {
    const leaveSoundMs = withLeaveSound ? this.playMembershipSound('leave') : 0;
    this.closed = true;
    this.captureRequest?.abort();
    this.releaseInput();
    this.disposeGate();
    this.monitor?.disconnect();
    logger.info('audio', 'Audio capture stopped');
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
