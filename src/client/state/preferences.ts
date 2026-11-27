import { z } from 'zod'
import { defaultSettings, type MeshSettings } from '../rtc/types'
import { sessionSchema, type Session } from './protocol'

const sessionKey = 'meshchat.session.v1'
const settingsKey = 'meshchat.settings.v1'

export function readSession(): { session: Session | null; expired: boolean } {
  try {
    const record = sessionStorage.getItem(sessionKey)
    if (record) {
      const parsed = sessionSchema.safeParse(JSON.parse(record))
      if (parsed.success && parsed.data.expiresAt > Date.now()) return { session: parsed.data, expired: false }
      sessionStorage.removeItem(sessionKey)
      return { session: null, expired: true }
    }
  } catch { /* Storage may be disabled in private browsing. */ }
  return { session: null, expired: false }
}

export function saveSession(session: Session | null) {
  try {
    if (session) sessionStorage.setItem(sessionKey, JSON.stringify(session))
    else sessionStorage.removeItem(sessionKey)
  } catch { /* The in-memory session still works. */ }
}

const persistedSettings = z.object({
  inputDevice: z.string(), outputDevice: z.string(),
  inputVolume: z.number().min(0).max(2), outputVolume: z.number().min(0).max(2),
  echoCancellation: z.boolean(), noiseSuppression: z.boolean(), autoGainControl: z.boolean(),
  pushToTalk: z.boolean(), membershipSounds: z.boolean(), shareHistory: z.boolean(),
  bitrate: z.enum(['adaptive', 'economy', 'standard', 'clear', 'high', 'custom']),
  customKbps: z.number().min(16).max(64), relayPolicy: z.enum(['direct', 'ask', 'auto']),
  relayProvider: z.enum(['cloudflare', 'custom']),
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
