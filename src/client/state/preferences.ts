import * as z from 'zod/mini'
import { defaultSettings, normalizeBitrate, screenBitrate, screenFrameRates, screenResolutions, type MeshSettings } from '../rtc/types'
import { membershipSchema, type Membership } from './protocol'

const membershipKey = (roomId: string) => 'meshchat.member.' + roomId
const activeRoomKey = 'meshchat.activeRoom'
const settingsKey = 'meshchat.settings.v1'

export function readActiveRoom(): string | null {
  try { return sessionStorage.getItem(activeRoomKey) }
  catch { return null }
}

export function saveActiveRoom(roomId: string | null) {
  try {
    if (roomId) sessionStorage.setItem(activeRoomKey, roomId)
    else sessionStorage.removeItem(activeRoomKey)
  } catch { /* The room can still run without storage. */ }
}

export function readMembership(roomId: string): Membership | null {
  try {
    const key = membershipKey(roomId)
    const record = sessionStorage.getItem(key)
    if (record) {
      const parsed = membershipSchema.safeParse(JSON.parse(record))
      if (parsed.success && parsed.data.expiresAt > Date.now()) return parsed.data
      sessionStorage.removeItem(key)
    }
  } catch { /* Storage may be disabled in private browsing. */ }
  return null
}

export function saveMembership(roomId: string, membership: Membership | null) {
  try {
    if (membership) sessionStorage.setItem(membershipKey(roomId), JSON.stringify(membership))
    else sessionStorage.removeItem(membershipKey(roomId))
  } catch { /* The in-memory credential still works. */ }
}

const volume = z.catch(z.number().check(z.minimum(0), z.maximum(3)), 1)
const persistedSettings = z.partial(z.object({
  inputDevice: z.string(), outputDevice: z.string(),
  inputVolume: volume, outputVolume: volume,
  inputGainMode: z.catch(z.enum(['manual', 'auto']), 'manual'),
  outputGainMode: z.catch(z.enum(['manual', 'auto']), 'manual'),
  echoCancellation: z.boolean(), noiseSuppression: z.boolean(), autoGainControl: z.boolean(),
  pushToTalk: z.boolean(), membershipSounds: z.boolean(), shareHistory: z.boolean(),
  historyBudgetMB: z.catch(z.int().check(z.minimum(-1), z.maximum(1024)), -1),
  historyMessageLimit: z.catch(z.int().check(z.minimum(0), z.maximum(100)), 100),
  showNetworkRates: z.catch(z.boolean(), true),
  networkIntervalMs: z.catch(z.int().check(z.minimum(500), z.maximum(30000)), 3000),
  screenMode: z.catch(z.enum(['adaptive', 'manual']), defaultSettings.screenMode),
  screenResolution: z.catch(z.literal(screenResolutions), defaultSettings.screenResolution),
  screenFps: z.catch(z.literal(screenFrameRates), defaultSettings.screenFps),
  screenBitrateKbps: z.catch(z.int().check(z.minimum(screenBitrate.min), z.maximum(screenBitrate.max)), screenBitrate.initial),
  screenQuality: z.catch(z.enum(['detail', 'balanced', 'motion']), defaultSettings.screenQuality),
  screenAudio: z.catch(z.boolean(), false),
  audioProcessingMode: z.catch(z.enum(['standard', 'enhanced']), 'standard'),
  noiseGateMode: z.catch(z.enum(['off', 'auto', 'manual']), 'off'),
  noiseGateThresholdDbfs: z.catch(z.int().check(z.minimum(-60), z.maximum(-25)), -48),
  debugMode: z.catch(z.boolean(), false),
  messageSoundEnabled: z.boolean(), inAppNotificationsEnabled: z.boolean(),
  desktopNotificationsEnabled: z.boolean(), silentDesktopNotifications: z.boolean(),
  bitrateMode: z.catch(z.enum(['adaptive', 'manual']), 'adaptive'),
  maxBitrateKbps: z.transform(normalizeBitrate),
  relayPolicy: z.enum(['direct', 'ask', 'auto']),
  asrLang: z.catch(z.enum(['auto', 'zh-Hans', 'zh-Hant', 'en', 'ja']), 'zh-Hans'),
  asrThreads: z.catch(z.enum(['single', 'multi']), 'single'),
}))

const legacyRates = { economy: 16, standard: 24, clear: 32, high: 48 } as const
const hasOwn = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key)

export function readSettings(): MeshSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(settingsKey) ?? '{}')
    const options = persistedSettings.parse(raw)
    const settings = { ...defaultSettings, ...options }
    if (hasOwn(raw, 'bitrate') || hasOwn(raw, 'customKbps')) {
      if (!hasOwn(raw, 'bitrateMode')) {
        const mode = raw.bitrate
        if (mode === 'custom' || (typeof mode === 'string' && hasOwn(legacyRates, mode))) {
          settings.bitrateMode = 'manual'
          settings.maxBitrateKbps = mode === 'custom' ? normalizeBitrate(raw.customKbps) : legacyRates[mode as keyof typeof legacyRates]
        }
      }
      saveSettings(settings)
    }
    return settings
  } catch {
    return { ...defaultSettings }
  }
}

export function saveSettings(settings: MeshSettings) {
  try {
    localStorage.setItem(settingsKey, JSON.stringify(persistedSettings.parse(settings)))
  } catch { /* Settings remain available for this page lifetime. */ }
}
