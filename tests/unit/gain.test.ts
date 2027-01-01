import { describe, expect, it } from 'vitest'
import { automaticGain, manualGain } from '../../src/client/rtc/gain'

describe('local audio gain', () => {
  it('caps automatic gain at 200%, leaves silence alone and reduces peaks', () => {
    expect(automaticGain(0.035, new Float32Array([0.04]))).toBe(2)
    expect(automaticGain(0, new Float32Array([0]))).toBe(1)
    expect(automaticGain(0.08, new Float32Array([1]))).toBe(0.92)
    expect(automaticGain(0.4, new Float32Array([0.7]))).toBe(0.3)
    expect(automaticGain(NaN, new Float32Array([NaN]))).toBe(1)
  })

  it('bounds manual output or input gain to 0–300%', () => {
    expect(manualGain(4)).toBe(3)
    expect(manualGain(2.5)).toBe(2.5)
    expect(manualGain(-1)).toBe(0)
    expect(manualGain(Infinity)).toBe(1)
  })
})
