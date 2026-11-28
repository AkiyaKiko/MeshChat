import { z } from 'zod'
import { defaultSettings, type MeshSettings } from '../rtc/types'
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

const persistedSettings = z.object({
  inputDevice: z.string(), outputDevice: z.string(),
  inputVolume: z.number().min(0).max(2), outputVolume: z.number().min(0).max(2),
  echoCancellation: z.boolean(), noiseSuppression: z.boolean(), autoGainControl: z.boolean(),
  pushToTalk: z.boolean(), membershipSounds: z.boolean(), shareHistory: z.boolean(),
  audioProcessingMode: z.enum(['standard', 'enhanced']).catch('standard'),
  noiseGateMode: z.enum(['off', 'auto', 'manual']).catch('off'),
  noiseGateThresholdDbfs: z.number().int().min(-60).max(-25).catch(-48),
  debugMode: z.boolean().catch(false),
  messageSoundEnabled: z.boolean(), inAppNotificationsEnabled: z.boolean(),
  desktopNotificationsEnabled: z.boolean(), silentDesktopNotifications: z.boolean(),
  bitrate: z.enum(['adaptive', 'economy', 'standard', 'clear', 'high', 'custom']),
  customKbps: z.number().min(16).max(64), relayPolicy: z.enum(['direct', 'ask', 'auto']),
}).partial()

export function readSettings(): MeshSettings {
  try {
    const options = persistedSettings.parse(JSON.parse(localStorage.getItem(settingsKey) ?? '{}'))
    return { ...defaultSettings, ...options }
  } catch {
    return { ...defaultSettings }
  }
}

export function saveSettings(settings: MeshSettings) {
  try {
    localStorage.setItem(settingsKey, JSON.stringify(persistedSettings.parse(settings)))
  } catch { /* Settings remain available for this page lifetime. */ }
}
