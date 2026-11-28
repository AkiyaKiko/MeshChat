export const DBFS_FLOOR = -120;
const ATTACK_MS = 200;
const RELEASE_MS = 400;
const RELEASE_OFFSET_DB = 3;

export function signalRms(samples: Float32Array): number {
  if (!samples.length) return 0;
  let energy = 0;
  for (const sample of samples) {
    if (Number.isFinite(sample)) energy += sample * sample;
  }
  return Math.sqrt(energy / samples.length);
}

export function rmsToDbfs(rms: number): number {
  if (!Number.isFinite(rms) || rms <= 0) return DBFS_FLOOR;
  return Math.max(DBFS_FLOOR, Math.min(0, 20 * Math.log10(rms)));
}

export class VoiceActivityDetector {
  private active = false;
  private threshold?: number;
  private pendingSince?: number;

  get speaking() { return this.active; }

  update(dbfs: number, threshold: number, now: number): boolean {
    if (threshold !== this.threshold) {
      this.threshold = threshold;
      this.pendingSince = undefined;
    }
    const level = Number.isFinite(dbfs) ? dbfs : DBFS_FLOOR;
    const shouldTransition = this.active ? level < threshold - RELEASE_OFFSET_DB : level >= threshold;
    if (!shouldTransition) {
      this.pendingSince = undefined;
    } else {
      this.pendingSince ??= now;
      if (now - this.pendingSince >= (this.active ? RELEASE_MS : ATTACK_MS)) {
        this.active = !this.active;
        this.pendingSince = undefined;
      }
    }
    return this.active;
  }

  reset() {
    this.active = false;
    this.pendingSince = undefined;
  }
}
