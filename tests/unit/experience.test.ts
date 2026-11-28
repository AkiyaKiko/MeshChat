import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkRecent, parseRecent } from '../../src/client/state/recentRooms'
import { ApiError, type RoomInfo } from '../../src/client/state/protocol'
import { dismissToast, pauseToast, pushToast, toasts } from '../../src/client/state/toasts'
import { debugEntries, enableDebug, logger } from '../../src/client/state/debug'
import { SoftNoiseGate } from '../../src/client/rtc/noiseGate'

const room = { id: 'room', name: 'Updated room', memberCount: 2 } as RoomInfo

afterEach(() => {
  for (const item of toasts.getState().items) dismissToast(item.id)
  vi.useRealTimers()
  enableDebug(false)
})

describe('recent room checks', () => {
  it('maps live and empty rooms and only treats 404 as ended', async () => {
    await expect(checkRecent('room', async () => room)).resolves.toEqual({ status: 'active', name: room.name, count: 2 })
    await expect(checkRecent('room', async () => ({ ...room, memberCount: 0 }))).resolves.toMatchObject({ status: 'available' })
    for (const [cause, status] of [[new ApiError('missing', 404), 'ended'], [new ApiError('busy', 503), 'unreachable'], [new TypeError('offline'), 'unreachable']]) {
      await expect(checkRecent('room', async () => { throw cause })).resolves.toEqual({ status })
    }
  })

  it('accepts older records and limits, deduplicates and strips extra properties', () => {
    const records = [{ id: 'room', name: 'Room', date: 1000, arbitrary: true }]
    expect(parseRecent([...records, ...records, null, { id: '../bad', name: 'Bad', date: 5 }])).toEqual([{ id: 'room', name: 'Room', date: 1000 }])
    expect(parseRecent(Array.from({ length: 10 }, (_, id) => ({ id: String(id), name: 'Room', date: 2000 })))).toHaveLength(5)
  })
})

describe('in-memory notifications and diagnostics', () => {
  it('stacks toasts, deduplicates errors, pauses for both hover and focus, and expires', () => {
    vi.useFakeTimers()
    const first = pushToast({ type: 'error', title: 'Failure' })
    expect(pushToast({ type: 'error', title: 'Failure' })).toBe(first)
    const second = pushToast({ type: 'success', title: 'Done' })
    expect(toasts.getState().items).toHaveLength(2)
    vi.advanceTimersByTime(1000)
    pauseToast(first, 'hover', true)
    pauseToast(first, 'focus', true)
    pauseToast(first, 'hover', false)
    vi.advanceTimersByTime(10000)
    expect(toasts.getState().items.map(item => item.id)).toEqual([first])
    pauseToast(first, 'focus', false)
    vi.advanceTimersByTime(4000)
    expect(toasts.getState().items).toHaveLength(0)
    dismissToast(second)
  })

  it('bounds the logs and only stores allowlisted fields and labels', () => {
    logger.info('audio', 'Ignored')
    expect(debugEntries.getState().entries).toHaveLength(0)
    enableDebug(true)
    for (let i = 0; i < 2003; i++) logger.debug('room', 'Retry', { attempt: i })
    logger.info('api', 'Request completed', {
      status: 200, method: 'GET', endpoint: '/api/rooms/:id', reason: 'example-private-value',
      memberToken: 'example-token', password: 'example-password', peak: Infinity,
    })
    const entries = debugEntries.getState().entries
    expect(entries).toHaveLength(2000)
    expect(entries[0].details?.attempt).toBe(4)
    expect(entries[1999].details).toEqual({ status: 200, method: 'GET', endpoint: '/api/rooms/:id' })
  })
})

describe('real-time noise gate', () => {
  const rate = 48000
  const frame = 128
  function signal(gate: SoftNoiseGate, frequency: number, amplitude: number, seconds: number) {
    const input = new Float32Array(frame), output = new Float32Array(frame)
    for (let offset = 0; offset < seconds * rate; offset += frame) {
      for (let i = 0; i < frame; i++) input[i] = amplitude * Math.sin(2 * Math.PI * frequency * (i + offset) / rate)
      gate.process(input, output)
    }
    return Math.max(...output.map(Math.abs))
  }

  it('is off by default and applies a gradual attack, hold and release in manual mode', () => {
    const gate = new SoftNoiseGate(rate)
    expect(signal(gate, 200, .001, .05)).toBeCloseTo(.001, 4)
    gate.configure('manual', -48)
    expect(signal(gate, 200, .001, .6)).toBeLessThan(.00007)
    expect(gate.diagnostics.open).toBe(false)
    expect(signal(gate, 300, .06, .04)).toBeGreaterThan(.05)
    expect(gate.diagnostics.open).toBe(true)
    signal(gate, 300, .001, .15)
    expect(gate.diagnostics.open).toBe(true)
    signal(gate, 300, .001, .08)
    expect(gate.diagnostics.open).toBe(false)
  })

  it('calibrates a quiet floor and freezes it during speech above the SNR margin', () => {
    const gate = new SoftNoiseGate(rate)
    gate.configure('auto', -48)
    gate.calibrate()
    expect(gate.diagnostics.calibrating).toBe(true)
    signal(gate, 70, 0.004, 2.1)
    expect(gate.diagnostics).toMatchObject({ calibrating: false, open: false })
    const floor = gate.diagnostics.floor!
    expect(floor).toBeGreaterThan(-57)
    expect(floor).toBeLessThan(-47)
    expect(signal(gate, 300, .05, .1)).toBeGreaterThan(.04)
    expect(gate.diagnostics).toMatchObject({ floor, open: true })
  })
})
