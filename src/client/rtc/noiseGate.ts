import type { GateDiagnostics, NoiseGateMode } from './types'
import { rmsToDbfs } from './voiceActivity'

const attenuation = 10 ** (-27 / 20)
const bound = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

export class SoftNoiseGate {
  private mode: NoiseGateMode = 'off'
  private manual = -48
  private floor = -62
  private remaining = 0
  private quietSamples = 0
  private calibrationSamples = 0
  private calibration = new Uint32Array(97)
  private envelope = 1
  private priorSample = 0
  private priorSign = false
  private readonly attack: number
  private readonly release: number
  readonly diagnostics: GateDiagnostics = { level: -120, threshold: -48, open: true, calibrating: false }

  constructor(private rate: number) {
    this.attack = 1 - Math.exp(-1 / (rate * 0.003))
    this.release = 1 - Math.exp(-1 / (rate * 0.085))
  }

  configure(mode: NoiseGateMode, threshold: number) {
    this.mode = mode
    this.manual = Number.isFinite(threshold) ? bound(threshold, -60, -25) : -48
    if (mode !== 'auto') this.diagnostics.calibrating = false
    if (mode === 'off') this.remaining = 0
  }

  calibrate() {
    if (this.mode !== 'auto') return
    this.calibration.fill(0)
    this.calibrationSamples = this.quietSamples = 0
    this.diagnostics.calibrating = true
  }

  process(input: Float32Array, output: Float32Array) {
    if (this.mode === 'off' && this.envelope > 0.999) {
      for (let i = 0; i < output.length; i++) output[i] = Number.isFinite(input[i]) ? input[i] : 0
      this.diagnostics.open = true
      this.diagnostics.floor = undefined
      return
    }
    let squares = 0
    let detailEnergy = 0
    let crossings = 0
    for (let i = 0; i < input.length; i++) {
      const sample = Number.isFinite(input[i]) ? input[i] : 0
      squares += sample * sample
      const detail = sample - this.priorSample
      detailEnergy += detail * detail
      this.priorSample = sample
      if ((sample >= 0) !== this.priorSign) crossings++
      this.priorSign = sample >= 0
    }
    const level = rmsToDbfs(Math.sqrt(squares / Math.max(1, input.length)))
    const threshold = this.mode === 'auto' ? bound(this.floor + 10, -60, -31) : this.manual
    const closeThreshold = threshold - 4
    // Broadband transients and near-periodic low-frequency rumble are weak speech evidence.
    const zeroCrossing = crossings / Math.max(1, input.length)
    const spectralRatio = squares > 0 ? detailEnergy / squares : 0
    const voiced = level >= (this.remaining ? closeThreshold : threshold) &&
      zeroCrossing >= 0.006 && zeroCrossing < 0.36 && spectralRatio >= 0.00022 && spectralRatio < 1.5
    if (this.mode === 'auto') {
      if (this.diagnostics.calibrating) {
        this.calibrationSamples += input.length
        if (!voiced) {
          this.calibration[bound(Math.round(level) + 96, 0, 96)] += input.length
          this.quietSamples += input.length
        }
        if (this.calibrationSamples >= 2 * this.rate) {
          let seen = 0
          if (this.quietSamples >= 0.5 * this.rate) for (let i = 0; i < this.calibration.length; i++) {
            seen += this.calibration[i]
            if (seen >= 0.35 * this.quietSamples) { this.floor = bound(i - 96, -80, -39); break }
          }
          this.diagnostics.calibrating = false
        }
      } else if (!voiced && !this.remaining && level > -96) {
        const alpha = 1 - Math.exp(-input.length / (this.rate * (level > this.floor ? 8 : 2)))
        this.floor = bound(this.floor + alpha * (bound(level, -80, this.floor + 12) - this.floor), -80, -39)
      }
    }
    const opens = this.mode === 'auto' ? voiced : level >= (this.remaining ? closeThreshold : threshold)
    if (opens && this.mode !== 'off') this.remaining = Math.round(this.rate * 0.2)
    else this.remaining = Math.max(0, this.remaining - input.length)
    const open = this.mode === 'off' || this.remaining > 0
    const target = open ? 1 : attenuation
    const rate = open ? this.attack : this.release
    for (let i = 0; i < output.length; i++) {
      this.envelope += (target - this.envelope) * rate
      output[i] = (Number.isFinite(input[i]) ? input[i] : 0) * this.envelope
    }
    this.diagnostics.level = level
    this.diagnostics.threshold = threshold
    this.diagnostics.floor = this.mode === 'auto' ? this.floor : undefined
    this.diagnostics.open = open
  }
}
