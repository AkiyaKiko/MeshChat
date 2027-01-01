import { describe, expect, it } from 'vitest'
import { screenEncoding } from '../../src/client/rtc/screenShare'
import { defaultSettings } from '../../src/client/rtc/types'

describe('screen sharing upload policy', () => {
  const source = { width: 1920, height: 1080 }

  it('applies a manual per-viewer bitrate, resolution and frame-rate cap', () => {
    expect(screenEncoding({ ...defaultSettings, screenMode: 'manual', screenResolution: 720, screenFps: 10,
      screenBitrateKbps: 1500 }, source, 4, 250)).toEqual({
      maxBitrate: 1500000, maxFramerate: 10, scaleResolutionDownBy: 1.5,
    })
  })

  it('shares the available upload budget between active viewers and uses a conservative fallback', () => {
    expect(screenEncoding(defaultSettings, source, 1, 1800)).toMatchObject({ maxBitrate: 1296000, scaleResolutionDownBy: 1 })
    expect(screenEncoding(defaultSettings, source, 4, 1800)).toMatchObject({ maxBitrate: 324000, maxFramerate: 10, scaleResolutionDownBy: 2.25 })
    expect(screenEncoding(defaultSettings, source, 1)).toMatchObject({ maxBitrate: 900000, scaleResolutionDownBy: 1.5 })
    expect(screenEncoding(defaultSettings, source, 2, 50000).maxBitrate).toBe(2400000)
  })

  it('supports 60 fps in manual mode and when the automatic budget permits it', () => {
    const settings = { ...defaultSettings, screenFps: 60, screenBitrateKbps: 6000 } as const
    expect(screenEncoding({ ...settings, screenMode: 'manual' }, source, 1).maxFramerate).toBe(60)
    expect(screenEncoding(settings, source, 1, 10000).maxFramerate).toBe(60)
    expect(screenEncoding(settings, source, 2, 10000).maxFramerate).toBe(30)
  })
})
