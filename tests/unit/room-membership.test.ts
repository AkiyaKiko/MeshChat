import { afterEach, describe, expect, it, vi } from 'vitest'
import { RoomDurableObject } from '../../src/worker/room'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(protected ctx: DurableObjectState) {}
  },
}))

async function openRoom(initial?: unknown) {
  const stored = new Map<string, unknown>()
  if (initial) stored.set('room', structuredClone(initial))
  let alarm: number | null = null
  let ready: Promise<unknown> | undefined
  const state = {
    id: { name: 'local-room' },
    blockConcurrencyWhile: (initialize: () => Promise<unknown>) => { ready = initialize() },
    getWebSockets: () => [],
    storage: {
      get: async (key: string) => structuredClone(stored.get(key)),
      put: async (key: string, value: unknown) => { stored.set(key, structuredClone(value)) },
      getAlarm: async () => alarm,
      setAlarm: async (time: number) => { alarm = time },
      deleteAlarm: async () => { alarm = null },
      deleteAll: async () => { stored.clear() },
    },
  }
  const room = new RoomDurableObject(state as unknown as DurableObjectState, {} as Env)
  await ready
  const send = (action: string, data?: object, token?: string) => room.fetch(new Request('https://room/' + action, {
    method: 'POST',
    headers: token ? { Authorization: 'Bearer ' + token } : undefined,
    body: data && JSON.stringify(data),
  }))
  return { room, stored, send }
}

describe('room member capabilities', () => {
  afterEach(() => vi.useRealTimers())

  it('stores only the SHA-256 digest and returns no capability on reconnect', async () => {
    const { send, stored } = await openRoom()
    const response = await send('create', { name: 'Room', username: 'Host' })
    expect(response.status).toBe(201)
    const { memberToken, self, ticket, expiresAt } = await response.json()
    const persisted = stored.get('room')
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(memberToken))
    expect(persisted).toMatchObject({ grants: { [self.userId]: { tokenHash: Buffer.from(hash).toString('hex') } } })
    expect(JSON.stringify(persisted)).not.toContain(memberToken)
    const response2 = await send('reconnect', undefined, memberToken)
    expect(response2.status).toBe(200)
    const reconnected = await response2.json()
    expect(reconnected).toMatchObject({ self, expiresAt })
    expect(reconnected).not.toHaveProperty('memberToken')
    expect(reconnected.ticket).not.toBe(ticket)
  })

  it('expires tickets at 30 seconds and rejects expired member credentials', async () => {
    const start = new Date('2026-01-01T00:00:00Z')
    vi.setSystemTime(start)
    const { send, room, stored } = await openRoom()
    const { memberToken, ticket } = await (await send('create', { name: 'Room', username: 'Host' })).json()
    vi.setSystemTime(start.getTime() + 30_001)
    const late = await room.fetch(new Request('https://room/socket', {
      headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'meshchat, ' + ticket },
    }))
    expect(late.status).toBe(403)
    expect((await send('reconnect', undefined, memberToken)).status).toBe(200)

    // Load a recently disconnected member whose absolute lifetime has ended.
    const persisted = stored.get('room') as { emptyUntil?: number; grants: Record<string, { offlineUntil: number }> }
    const expired = start.getTime() + 8 * 60 * 60 * 1000 + 1
    vi.setSystemTime(expired)
    persisted.emptyUntil = expired + 45_000
    for (const grant of Object.values(persisted.grants)) grant.offlineUntil = expired + 45_000
    const reopened = await openRoom(persisted)
    expect((await reopened.send('reconnect', undefined, memberToken)).status).toBe(401)
    expect(reopened.stored.get('room')).toMatchObject({ grants: {} })
  })

  it('invalidates legacy grants while retaining room metadata and password hash', async () => {
    const now = Date.now()
    const { stored, send } = await openRoom({
      id: 'local-room', name: 'Old room', owner: 'old', locked: true, maxParticipants: 8,
      password: { salt: 'existing-salt', verifier: 'existing-verifier' },
      grants: { old: { username: 'Legacy', expiresAt: now + 60_000, offlineUntil: now + 45_000 } },
    })
    expect(await (await send('info')).json()).toMatchObject({ room: {
      name: 'Old room', locked: true, hasPassword: true, maxParticipants: 8,
    } })
    expect(stored.get('room')).toMatchObject({
      grants: {}, password: { salt: 'existing-salt', verifier: 'existing-verifier' },
    })
  })
})
