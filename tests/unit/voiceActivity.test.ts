import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoomAudio } from '../../src/client/rtc/audio';
import { DBFS_FLOOR, rmsToDbfs, signalRms, VoiceActivityDetector } from '../../src/client/rtc/voiceActivity';
import { defaultSettings } from '../../src/client/rtc/types';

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
    expect(detector.update(-39, -38, 0)).toBe(false);
    expect(detector.update(-30, -38, 100)).toBe(false);
    expect(detector.update(-55, -38, 220)).toBe(false);
    expect(detector.update(-38, -38, 300)).toBe(false);
    expect(detector.update(-30, -38, 499)).toBe(false);
    expect(detector.update(-38, -38, 500)).toBe(true);
  });

  it('retains speaking around the threshold and through short gaps, then releases after 400 ms', () => {
    const detector = new VoiceActivityDetector();
    detector.update(-32, -38, 0);
    expect(detector.update(-32, -38, 200)).toBe(true);
    expect(detector.update(-42, -38, 300)).toBe(true);
    expect(detector.update(-38.5, -38, 420)).toBe(true);
    expect(detector.update(-41, -38, 600)).toBe(true);
    expect(detector.update(-42, -38, 700)).toBe(true);
    expect(detector.update(-42, -38, 1099)).toBe(true);
    expect(detector.update(-42, -38, 1100)).toBe(false);
  });

  it('re-evaluates immediately when the threshold changes while honoring the hold times', () => {
    const detector = new VoiceActivityDetector();
    detector.update(-45, -38, 0);
    expect(detector.update(-45, -38, 500)).toBe(false);
    expect(detector.update(-45, -50, 500)).toBe(false);
    expect(detector.update(-45, -50, 700)).toBe(true);
    expect(detector.update(-45, -30, 700)).toBe(true);
    expect(detector.update(-45, -30, 1100)).toBe(false);
  });
});

class TestTrack {
  readyState = 'live';
  enabled = true;
  stop() { this.readyState = 'ended'; }
}

class TestStream {
  constructor(private tracks: TestTrack[]) {}
  getAudioTracks() { return this.tracks; }
  getTracks() { return this.tracks; }
}

class TestNode {
  connect = vi.fn();
  disconnect = vi.fn();
  gain = { value: 1 };
}

class TestAnalyser extends TestNode {
  amplitude = 0;
  getFloatTimeDomainData(samples: Float32Array) { samples.fill(this.amplitude); }
}

describe('room voice activity', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses the same threshold for local and remote analysers with separate state and immediate mute/PTT', async () => {
    const analysers: TestAnalyser[] = [];
    const capture = vi.fn(async () => new TestStream([new TestTrack()]));
    const contexts = vi.fn();
    vi.stubGlobal('document', new EventTarget());
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('MediaStream', TestStream);
    vi.stubGlobal('HTMLMediaElement', class {});
    vi.stubGlobal('Audio', class { pause() {} });
    vi.stubGlobal('AudioContext', class {
      state = 'running';
      destination = new TestNode();
      constructor() { contexts(); }
      createGain() { return new TestNode(); }
      createMediaStreamSource() { return new TestNode(); }
      createMediaStreamDestination() { return { stream: new TestStream([new TestTrack()]) }; }
      createAnalyser() {
        const analyser = new TestAnalyser();
        analysers.push(analyser);
        return analyser;
      }
      async close() { this.state = 'closed'; }
    });
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: capture, getSupportedConstraints: () => ({}) } });
    const room = new RoomAudio(defaultSettings, () => {});
    try {
      await room.capture();
      room.attach('first', new TestTrack() as unknown as MediaStreamTrack);
      room.attach('second', new TestTrack() as unknown as MediaStreamTrack);
      const track = room.track;
      const [local, first, second] = analysers;
      local.amplitude = first.amplitude = 0.008;
      second.amplitude = 0.002;
      const sample = (now: number) => {
        room.sampleInput(now);
        return [room.selfSpeaking, room.isSpeaking('first', now), room.isSpeaking('second', now)];
      };
      expect(sample(0)).toEqual([false, false, false]);
      expect(sample(200)).toEqual([false, false, false]);
      room.setSpeakingThreshold(-50);
      expect(sample(200)).toEqual([false, false, false]);
      expect(sample(400)).toEqual([true, true, false]);
      expect(room.track).toBe(track);
      expect(track?.enabled).toBe(true);
      room.setPeerVolume('first', 0);
      room.setDeafened(true);
      expect(sample(500)).toEqual([true, true, false]);
      room.setMuted(true);
      expect(room.selfSpeaking).toBe(false);
      expect(sample(600)).toEqual([false, true, false]);
      room.setMuted(false);
      await room.configure({ ...defaultSettings, speakingThresholdDbfs: -50, pushToTalk: true });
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
});
