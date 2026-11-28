import { createStore } from 'zustand/vanilla'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
export type LogScope = 'app' | 'room' | 'api' | 'webrtc' | 'audio' | 'notifications'
export type DebugDetails = Record<string, string | number | boolean | undefined>
export type DebugEntry = {
  id: number; timestamp: number; level: LogLevel; scope: LogScope; message: string; details?: DebugDetails;
}

const maxEntries = 2000
const fields = new Set([
  'status', 'duration', 'method', 'endpoint', 'code', 'attempt', 'ice', 'connection', 'quality', 'mode',
  'sampleRate', 'channelCount', 'sampleSize', 'latency', 'aec', 'ns', 'agc', 'deviceSelected',
  'currentFrame', 'expectedFrame', 'quantum', 'fill', 'queued', 'ringLength', 'available',
  'rms', 'peak', 'clipping', 'reason', 'bufferState', 'open', 'enabled', 'permission', 'type', 'view', 'members',
])
const labels = new Set([
  'GET', 'POST', 'PATCH', 'DELETE', '/api/rooms/:id', '/api/rooms', '/api/rooms/:id/join',
  '/api/rooms/:id/reconnect', '/api/rooms/:id/leave', '/api/rooms/:id/invites', '/api/rooms/:id/kick',
  'new', 'checking', 'connecting', 'connected', 'completed', 'disconnected', 'failed', 'closed',
  'unknown', 'good', 'weak', 'standard', 'enhanced', 'off', 'auto', 'manual', 'granted', 'denied',
  'default', 'unsupported', 'lobby', 'room', 'settings', 'info', 'success', 'warning', 'error',
  'ready', 'worklet-unsupported', 'sample-rate', 'native-ns', 'wasm', 'model', 'worklet', 'initialization',
  'capture', 'runtime', 'buffer', 'output', 'frame-gap', 'quantum-change', 'underrun', 'invalid-state',
  'active', 'available', 'ended', 'unreachable',
])

export const debugEntries = createStore<{ entries: DebugEntry[] }>(() => ({ entries: [] }))
let enabled = false
let sequence = 0

export function enableDebug(value: boolean) {
  enabled = value
  if (!value) clearDebug()
}

export function clearDebug() { debugEntries.setState({ entries: [] }) }

function write(level: LogLevel, scope: LogScope, message: string, details?: DebugDetails) {
  if (!enabled) return
  // Only controlled labels and scalar telemetry reach the console. Never pass exceptions or payloads.
  const safe = details && Object.fromEntries(Object.entries(details).filter(([key, value]) =>
    fields.has(key) && (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
      || (typeof value === 'string' && labels.has(value)))))
  const entry = { id: ++sequence, timestamp: Date.now(), level, scope, message, details: safe }
  debugEntries.setState(({ entries }) => ({ entries: [...entries.slice(1 - maxEntries), entry] }))
}

export const logger = {
  debug: (scope: LogScope, message: string, details?: DebugDetails) => write('debug', scope, message, details),
  info: (scope: LogScope, message: string, details?: DebugDetails) => write('info', scope, message, details),
  warn: (scope: LogScope, message: string, details?: DebugDetails) => write('warn', scope, message, details),
  error: (scope: LogScope, message: string, details?: DebugDetails) => write('error', scope, message, details),
}
