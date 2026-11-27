import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RoomClient } from '../../src/client/state/roomClient'
import { parseRoomId } from '../../src/client/state/protocol'
import { readSettings, saveSettings } from '../../src/client/state/preferences'
import { defaultSettings } from '../../src/client/rtc/types'

vi.mock('../../src/client/rtc', () => ({
  MeshTransport: class {
    setPeers() {}
    setUsername() {}
    playMembershipSound() {}
    startMicrophone() { return Promise.resolve() }
    close() {}
  },
}))

const room = {
  id: 'room123', name: '语音测试', ownerId: 'room123:user123', maxParticipants: 20,
  participantCount: 1, hasPassword: true, locked: false,
}
const member = { participantId: room.ownerId, username: '鲸鱼', muted: true }
const expiresAt = () => Date.now() + 60_000
const admission = (ticket: string) => ({ room, self: member, resumeToken: 'resume-grant', ticket })
const snapshot = JSON.stringify({ type: 'room.snapshot', selfId: room.ownerId, participants: [member], room })

function storage() {
  const entries = new Map<string, string>()
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  }
}

class FakeSocket {
  static OPEN = 1
  static latest: FakeSocket
  readyState = 1
  onclose?: (event: { code: number }) => void
  onmessage?: (event: { data: string }) => void
  send = vi.fn()
  close = vi.fn()
  constructor(readonly url: URL, readonly protocols: string[]) { FakeSocket.latest = this }
}

describe('room client', () => {
  let client: RoomClient
  let stop: () => void
  const fetchMock = vi.fn<typeof fetch>()
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout: globalThis.setTimeout }))
    vi.stubGlobal('location', new URL('https://mesh.test/'))
    vi.stubGlobal('history', { pushState: vi.fn(), replaceState: vi.fn() })
    vi.stubGlobal('WebSocket', FakeSocket)
    vi.stubGlobal('RTCPeerConnection', class {})
    vi.stubGlobal('sessionStorage', storage())
    vi.stubGlobal('localStorage', storage())
    vi.stubGlobal('fetch', fetchMock.mockReset())
    client = new RoomClient(new QueryClient())
    stop = client.start()
  })
  afterEach(() => {
    stop()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  async function enter(firstSnapshot = snapshot) {
    fetchMock.mockResolvedValueOnce(Response.json({ token: 'signed', userId: 'user123', expiresAt: expiresAt() }))
    await client.login()
    fetchMock.mockResolvedValueOnce(Response.json(admission('ticket-one')))
    await client.joinRoom({ roomId: room.id, username: member.username, password: 'room-password' })
    FakeSocket.latest.onmessage?.({ data: firstSnapshot })
    expect(client.store.getState().status).toBe('connected')
  }

  it('renews one-time websocket tickets after disconnect without retaining the password', async () => {
    await enter()
    const first = FakeSocket.latest
    expect(first.url.href).toBe('wss://mesh.test/ws/rooms/room123')
    expect(first.protocols).toEqual(['meshchat', 'ticket-one'])
    first.onclose?.({ code: 1006 })
    expect(client.store.getState().status).toBe('reconnecting')
    fetchMock.mockResolvedValueOnce(Response.json(admission('ticket-two')))
    await vi.advanceTimersByTimeAsync(1000)
    const [, init] = fetchMock.mock.calls.at(-1)!
    expect(JSON.parse(String(init?.body))).toEqual({ username: member.username, resumeToken: 'resume-grant' })
    expect(FakeSocket.latest.protocols).toEqual(['meshchat', 'ticket-two'])
    FakeSocket.latest.onmessage?.({ data: snapshot })
    expect(client.store.getState().members[0].userId).toBe('user123')
    expect(client.store.getState().status).toBe('connected')
  })

  it('drops media and room data on expulsion and never reconnects', async () => {
    await enter()
    FakeSocket.latest.onclose?.({ code: 4003 })
    expect(client.store.getState()).toMatchObject({ room: null, mesh: null, members: [], status: 'idle' })
    expect(client.store.getState().error).toContain('移出')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('rebuilds a remote peer when its socket changes under the same participant ID', async () => {
    await enter()
    const mesh = client.store.getState().mesh!
    const setPeers = vi.spyOn(mesh, 'setPeers')
    const guest = { ...member, participantId: 'room123:user456' }
    const report = (connectionId: string) => FakeSocket.latest.onmessage?.({
      data: JSON.stringify({ type: 'room.snapshot', selfId: room.ownerId, room,
        participants: [member, { ...guest, connectionId }] }),
    })
    report('first')
    expect(setPeers).toHaveBeenLastCalledWith([guest.participantId], [])
    report('second')
    expect(setPeers).toHaveBeenLastCalledWith([guest.participantId], [guest.participantId])
    report('second')
    expect(setPeers).toHaveBeenLastCalledWith([guest.participantId], [])
  })

  it('plays sounds only for membership changes after the first snapshot', async () => {
    const guest = { ...member, participantId: 'room123:user456', connectionId: 'first' }
    const state = (participants: typeof member[]) => JSON.stringify({
      type: 'room.snapshot', selfId: room.ownerId, room, participants,
    })
    await enter(state([member, guest]))
    const sound = vi.spyOn(client.store.getState().mesh!, 'playMembershipSound')
    FakeSocket.latest.onmessage?.({ data: state([member, { ...guest, username: '新昵称', muted: false }]) })
    expect(sound).not.toHaveBeenCalled()
    FakeSocket.latest.onmessage?.({ data: state([member]) })
    FakeSocket.latest.onmessage?.({ data: state([member, guest]) })
    expect(sound.mock.calls).toEqual([['leave'], ['join']])
  })

  it('clears expired sessions and releases the room', async () => {
    await enter()
    await vi.advanceTimersByTimeAsync(60_100)
    expect(client.store.getState()).toMatchObject({ room: null, mesh: null, session: null, status: 'idle' })
    expect(sessionStorage.getItem('meshchat.session.v1')).toBeNull()
  })

  it('persists preferences while keeping relay credentials in memory', () => {
    saveSettings({ ...defaultSettings, membershipSounds: false, relayPolicy: 'direct', turnUrl: 'turn:host.test', turnUsername: 'user', turnPassword: 'secret' })
    expect(readSettings()).toMatchObject({ membershipSounds: false, relayPolicy: 'direct', turnPassword: '', turnUsername: '', turnUrl: '' })
  })

  it('accepts same-site invitations and rejects unrelated origins', () => {
    expect(parseRoomId('https://mesh.test/room/room123')).toBe('room123')
    expect(parseRoomId('https://another.test/room/room123')).toBeNull()
    expect(parseRoomId('  room123  ')).toBe('room123')
  })
})
