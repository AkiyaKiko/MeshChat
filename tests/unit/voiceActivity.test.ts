import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoomAudio } from '../../src/client/rtc/audio';
import { DBFS_FLOOR, rmsToDbfs, signalRms, VoiceActivityDetector } from '../../src/client/rtc/voiceActivity';
import { defaultSettings } from '../../src/client/rtc/types';
import { DenoiseError } from '../../src/client/rtc/denoise';

const denoise = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../../src/client/rtc/denoise', () => ({
  RNNOISE_SAMPLE_RATE: 48000,
  DenoiseNode: denoise,
  DenoiseError: class extends Error { constructor(readonly reason: string) { super(reason); } },
}));

describe('float RMS and dBFS', () => {
  it.each([
    [0, DBFS_FLOOR], [0.0001, -80], [0.01, -40], [0.1, -20],
    [0.5, -6.0206], [0.999, -0.00869], [1, 0],
  ])('converts samples with amplitude %d to %d dBFS', (amplitude, expected) => {
    expect(rmsToDbfs(signalRms(new Float32Array([amplitude, -amplitude])))).toBeCloseTo(expected, 4);
  });

  it('uses mean square energy and bounds empty, invalid and extremely quiet input', () => {
    expect(signalRms(new Float32Array([0.6, -0.8]))).toBeCloseTo(Math.sqrt(0.5));
    expect(signalRms(new Float32Array([0.5, NaN, Infinity, -Infinity]))).toBe(0.25);
    expect(rmsToDbfs(signalRms(new Float32Array()))).toBe(DBFS_FLOOR);
    expect(rmsToDbfs(signalRms(new Float32Array([NaN, Infinity, -Infinity])))).toBe(DBFS_FLOOR);
    for (const input of [Number.MIN_VALUE, NaN, Infinity, -Infinity]) expect(rmsToDbfs(input)).toBe(DBFS_FLOOR);
    expect(rmsToDbfs(1.5)).toBe(0);
  });
});

describe('speaking hysteresis', () => {
  it('requires 200 ms at or above threshold and rejects a short spike', () => {
    const detector = new VoiceActivityDetector();
    expect(detector.update(-39, 0)).toBe(false);
    expect(detector.update(-30, 100)).toBe(false);
    expect(detector.update(-55, 220)).toBe(false);
    expect(detector.update(-38, 300)).toBe(false);
    expect(detector.update(-30, 499)).toBe(false);
    expect(detector.update(-38, 500)).toBe(true);
  });

  it('retains speaking around the threshold and through short gaps, then releases after 400 ms', () => {
    const detector = new VoiceActivityDetector();
    detector.update(-32, 0);
    expect(detector.update(-32, 200)).toBe(true);
    expect(detector.update(-42, 300)).toBe(true);
    expect(detector.update(-38.5, 420)).toBe(true);
    expect(detector.update(-41, 600)).toBe(true);
    expect(detector.update(-42, 700)).toBe(true);
    expect(detector.update(-42, 1099)).toBe(true);
    expect(detector.update(-42, 1100)).toBe(false);
  });
});

class TestTrack {
  readyState = 'live';
  enabled = true;
  constructor(private settings: MediaTrackSettings = {}) {}
  getSettings() { return this.settings; }
  getCapabilities() { return { noiseSuppression: [true, false] }; }
  stop() { this.readyState = 'ended'; }
}

class TestStream {
  constructor(private tracks: TestTrack[]) {}
  getAudioTracks() { return this.tracks; }
  getTracks() { return this.tracks; }
}

class TestNode {
  outputs = new Set<TestNode>();
  connect(target: TestNode) { this.outputs.add(target); return target; }
  disconnect(target?: TestNode) { if (target) this.outputs.delete(target); else this.outputs.clear(); }
  context = { currentTime: 0 };
  gain = { value: 1, setTargetAtTime: (value: number) => { this.gain.value = value; } };
}

class TestAnalyser extends TestNode {
  amplitude = 0;
  getFloatTimeDomainData(samples: Float32Array) { samples.fill(this.amplitude); }
}

describe('room voice activity', () => {
  afterEach(() => { vi.unstubAllGlobals(); denoise.create.mockReset(); });

  function setup({ stuckNS = false }: { stuckNS?: boolean } = {}) {
    const analysers: TestAnalyser[] = [];
    const gains: TestNode[] = [];
    const destination = Object.assign(new TestNode(), { stream: new TestStream([new TestTrack()]) });
    const capture = vi.fn(async ({ audio }: { audio: MediaTrackConstraints }) => {
      const value = (key: 'noiseSuppression' | 'autoGainControl' | 'echoCancellation') => {
        const constraint = audio[key] as ConstrainBooleanParameters | undefined;
        return constraint?.exact ?? constraint?.ideal;
      };
      return new TestStream([new TestTrack({ noiseSuppression: stuckNS || value('noiseSuppression'),
        echoCancellation: value('echoCancellation'), autoGainControl: value('autoGainControl'), sampleRate: 48000, channelCount: 1 })]);
    });
    const contexts = vi.fn();
    vi.stubGlobal('document', new EventTarget());
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('MediaStream', TestStream);
    vi.stubGlobal('HTMLMediaElement', class {});
    vi.stubGlobal('Audio', class { pause() {} });
    vi.stubGlobal('AudioContext', class {
      state = 'running';
      sampleRate = 48000;
      destination = new TestNode();
      constructor() { contexts(); }
      createGain() { const node = new TestNode(); gains.push(node); return node; }
      createMediaStreamSource() { return new TestNode(); }
      createMediaStreamDestination() { return destination; }
      createAnalyser() {
        const analyser = new TestAnalyser();
        analysers.push(analyser);
        return analyser;
      }
      async close() { this.state = 'closed'; }
    });
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: capture,
      getSupportedConstraints: () => ({ echoCancellation: true, noiseSuppression: true, autoGainControl: true }) } });
    return { analysers, gains, destination, capture, contexts };
  }

  it('uses the same rules for local and remote analysers with separate state and immediate mute/PTT', async () => {
    const { analysers, capture, contexts } = setup();
    const room = new RoomAudio(defaultSettings, () => {});
    try {
      await room.capture();
      room.attach('first', new TestTrack() as unknown as MediaStreamTrack);
      room.attach('second', new TestTrack() as unknown as MediaStreamTrack);
      const track = room.track;
      const [, local, first, second] = analysers;
      local.amplitude = first.amplitude = 0.02;
      second.amplitude = 0.002;
      const sample = (now: number) => {
        room.sampleInput(now);
        return [room.selfSpeaking, room.isSpeaking('first', now), room.isSpeaking('second', now)];
      };
      expect(sample(0)).toEqual([false, false, false]);
      expect(sample(200)).toEqual([true, true, false]);
      expect(room.track).toBe(track);
      expect(track?.enabled).toBe(true);
      room.setPeerVolume('first', 0);
      room.setDeafened(true);
      expect(sample(500)).toEqual([true, true, false]);
      room.setMuted(true);
      expect(room.selfSpeaking).toBe(false);
      expect(sample(600)).toEqual([false, true, false]);
      room.setMuted(false);
      await room.configure({ ...defaultSettings, pushToTalk: true });
      expect(sample(800)).toEqual([false, true, false]);
      room.setPushActive(true);
      expect(sample(800)).toEqual([false, true, false]);
      expect(sample(1000)).toEqual([true, true, false]);
      room.setPushActive(false);
      expect(room.selfSpeaking).toBe(false);
      expect(sample(1100)).toEqual([false, true, false]);
      room.detach('first');
      expect(sample(1200)).toEqual([false, false, false]);
      expect(capture).toHaveBeenCalledOnce();
      expect(contexts).toHaveBeenCalledOnce();
    } finally { room.close(); }
  });

  it('applies automatic gain upstream and lets a peer override or inherit global playback gain', async () => {
    const { analysers, gains, capture } = setup();
    const settings = { ...defaultSettings, inputGainMode: 'auto', outputGainMode: 'auto' } as const;
    const room = new RoomAudio(settings, () => {});
    try {
      await room.capture();
      room.attach('first', new TestTrack() as unknown as MediaStreamTrack);
      const [raw, , incoming] = analysers;
      const microphoneGain = [...raw.outputs][0];
      const outputGain = [...incoming.outputs][0];
      raw.amplitude = incoming.amplitude = 0.035;
      room.sampleInput(0);
      room.isSpeaking('first', 0);
      expect(microphoneGain.gain.value).toBe(2);
      expect(outputGain.gain.value).toBe(2);
      room.setPeerVolume('first', 3);
      room.isSpeaking('first', 100);
      expect(outputGain.gain.value).toBe(3);
      room.setPeerVolume('first', undefined);
      await room.configure({ ...settings, inputGainMode: 'manual', inputVolume: 3, outputGainMode: 'manual', outputVolume: 2.5 });
      expect(microphoneGain.gain.value).toBe(3);
      expect(outputGain.gain.value).toBe(2.5);
      expect(gains[0].gain.value).toBe(1);
      expect(capture).toHaveBeenCalledOnce();
    } finally { room.close(); }
  });

  it('switches a single upstream graph, preserves AEC/AGC settings and recovers after a processor fault', async () => {
    const { gains, destination, capture, contexts } = setup();
    const trouble = vi.fn();
    const settings = { ...defaultSettings, autoGainControl: false };
    const enhanced = { ...settings, audioProcessingMode: 'enhanced' as const };
    const node = new TestNode();
    const enhancer = { node, healthy: true, dispose: vi.fn(() => node.disconnect()) };
    let fault: (reason: string) => void = () => {};
    denoise.create.mockImplementation(async (_context, _signal, handler) => { fault = handler; return enhancer; });
    const room = new RoomAudio(settings, () => {}, trouble);
    try {
      await room.capture();
      const track = room.track;
      expect(denoise.create).not.toHaveBeenCalled();
      expect(room.diagnostics.effects).toMatchObject({ echoCancellation: { applied: true },
        noiseSuppression: { applied: true }, autoGainControl: { applied: false } });
      await room.configure(enhanced);
      expect(capture.mock.calls[1][0].audio).toMatchObject({ noiseSuppression: { exact: false },
        echoCancellation: { ideal: true }, autoGainControl: { ideal: false } });
      expect(room.diagnostics).toMatchObject({ status: 'active', mode: 'enhanced', rnnoise: true,
        sampleRate: 48000, effects: { noiseSuppression: { requested: false, applied: false } } });
      await room.configure({ ...enhanced, echoCancellation: false });
      expect(denoise.create).toHaveBeenCalledOnce();
      expect(gains.filter(gain => gain.outputs.has(destination))).toHaveLength(1);
      fault('runtime');
      await vi.waitFor(() => expect(denoise.create).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(room.diagnostics).toMatchObject({ mode: 'standard', status: 'fallback',
        issue: 'runtime', rnnoise: false, effects: { noiseSuppression: { applied: true } } }));
      expect(enhancer.dispose).toHaveBeenCalledOnce();
      expect(trouble).toHaveBeenCalledWith('runtime');
      expect(room.track).toBe(track);
      expect(track?.enabled).toBe(true);
      expect(contexts).toHaveBeenCalledOnce();
      expect(gains.filter(gain => gain.outputs.has(destination))).toHaveLength(1);
    } finally { room.close(); }
  });

  it('monitors from the input gain into local playback while the outbound track stays muted', async () => {
    const { gains, destination, capture, contexts } = setup();
    const room = new RoomAudio(defaultSettings, () => {});
    try {
      await room.capture();
      room.setMuted(true);
      const track = room.track;
      const input = gains.find(gain => gain.outputs.has(destination))!;
      expect(room.setMonitor(true)).toBe(true);
      expect(capture).toHaveBeenCalledOnce();
      expect(contexts).toHaveBeenCalledOnce();
      expect(track?.enabled).toBe(false);
      expect(room.track).toBe(track);
      const monitor = [...input.outputs].find(node => node !== destination)!;
      expect(monitor).toBeDefined();
      expect(monitor.outputs.has(destination)).toBe(false);
      expect(room.setMonitor(false)).toBe(true);
      expect([...input.outputs]).toEqual([destination]);
      expect(track?.enabled).toBe(false);
    } finally { room.close(); }
  });

  it.each(['sample-rate', 'model', 'native-ns'] as const)('publishes a reason and sends Standard on %s failure', async reason => {
    setup({ stuckNS: reason === 'native-ns' });
    const node = new TestNode();
    const dispose = vi.fn();
    if (reason === 'native-ns') denoise.create.mockResolvedValue({ node, healthy: true, dispose });
    else denoise.create.mockRejectedValue(new DenoiseError(reason));
    const trouble = vi.fn();
    const room = new RoomAudio({ ...defaultSettings, audioProcessingMode: 'enhanced' }, () => {}, trouble);
    try {
      await room.capture();
      expect(room.diagnostics).toMatchObject({ mode: 'standard', issue: reason, rnnoise: false });
      expect(room.track?.enabled).toBe(true);
      expect(trouble).toHaveBeenCalledWith(reason);
      if (reason === 'native-ns') expect(dispose).toHaveBeenCalledOnce();
    } finally { room.close(); }
  });
});
