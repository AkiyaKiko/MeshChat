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
    setTyping() {}
    setSpeakingThreshold() {}
    async setSettings() {}
    startMicrophone() { return Promise.resolve() }
    close() {}
  },
}))

const room = {
  id: 'room123', name: '语音测试', ownerId: 'room123:user123', maxParticipants: 20,
  participantCount: 1, hasPassword: true, locked: false,
}
const member = { userId: 'user123', participantId: room.ownerId, username: '鲸鱼', muted: true }
const expiresAt = () => Date.now() + 60_000
const memberToken = 'a1'.repeat(32)
const reconnect = (ticket: string) => ({ room, self: member, expiresAt: expiresAt(), ticket })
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
    fetchMock.mockResolvedValueOnce(Response.json({ ...reconnect('ticket-one'), memberToken }))
    await client.joinRoom({ roomId: room.id, username: member.username, password: 'room-password' })
    FakeSocket.latest.onmessage?.({ data: firstSnapshot })
    expect(client.store.getState().status).toBe('connected')
  }

  it('renews one-time websocket tickets after disconnect without retaining the password', async () => {
    await enter()
    const first = FakeSocket.latest
    expect(fetchMock.mock.calls[0][1]?.headers).toBeInstanceOf(Headers)
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).has('Authorization')).toBe(false)
    expect(first.url.href).toBe('wss://mesh.test/ws/rooms/room123')
    expect(first.protocols).toEqual(['meshchat', 'ticket-one'])
    first.onclose?.({ code: 1006 })
    expect(client.store.getState().status).toBe('reconnecting')
    fetchMock.mockResolvedValueOnce(Response.json(reconnect('ticket-two')))
    await vi.advanceTimersByTimeAsync(1000)
    const [path, init] = fetchMock.mock.calls.at(-1)!
    expect(path).toBe('/api/rooms/room123/reconnect')
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer ' + memberToken)
    expect(init?.body).toBeUndefined()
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
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('rebuilds a remote peer when its socket changes under the same participant ID', async () => {
    await enter()
    const mesh = client.store.getState().mesh!
    const setPeers = vi.spyOn(mesh, 'setPeers')
    const guest = { ...member, userId: 'user456', participantId: 'room123:user456' }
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
    const guest = { ...member, userId: 'user456', participantId: 'room123:user456', connectionId: 'first' }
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

  it('keeps the capability in session storage and clears it when it expires', async () => {
    await enter()
    expect(sessionStorage.getItem('meshchat.member.room123')).toContain(memberToken)
    expect(localStorage.getItem('meshchat.member.room123')).toBeNull()
    await vi.advanceTimersByTimeAsync(60_100)
    expect(client.store.getState()).toMatchObject({ room: null, mesh: null, status: 'idle' })
    expect(sessionStorage.getItem('meshchat.member.room123')).toBeNull()
  })

  it('keeps the same connection during history navigation and only leaves on request', async () => {
    await enter()
    const mesh = client.store.getState().mesh!
    const socket = FakeSocket.latest
    const close = vi.spyOn(mesh, 'close')
    for (const path of ['/room/room123', '/', '/room/other-room', '/room/room123']) {
      location.pathname = path
      window.dispatchEvent(new Event('popstate'))
      expect(client.store.getState().mesh).toBe(mesh)
    }
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(socket.close).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('meshchat.member.room123')).toContain(memberToken)
    await expect(client.joinRoom({ roomId: 'other-room', username: 'Guest' })).rejects.toThrow('请先离开当前房间。')
    fetchMock.mockResolvedValueOnce(Response.json({ ok: true }))
    await client.leaveRoom()
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe('/api/rooms/room123/leave')
    expect(close).toHaveBeenCalledOnce()
    expect(sessionStorage.getItem('meshchat.activeRoom')).toBeNull()
  })

  it('restores the active membership from the lobby after bfcache', async () => {
    await enter()
    const socket = FakeSocket.latest
    window.dispatchEvent(new Event('pagehide'))
    expect(socket.close).toHaveBeenCalledOnce()
    expect(client.store.getState().departedRoomId).toBeNull()
    expect(location.pathname).toBe('/')
    fetchMock.mockResolvedValueOnce(Response.json(reconnect('restored')))
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await vi.advanceTimersByTimeAsync(0)
    expect(FakeSocket.latest.protocols).toEqual(['meshchat', 'restored'])
    expect(location.pathname).toBe('/')
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe('/api/rooms/room123/reconnect')
  })

  it('persists preferences while keeping relay credentials in memory', () => {
    localStorage.setItem('meshchat.settings.v1', JSON.stringify({ inputVolume: 0.4, membershipSounds: false }))
    expect(readSettings()).toMatchObject({ inputVolume: 0.4, membershipSounds: false, messageSoundEnabled: true, inAppNotificationsEnabled: true, desktopNotificationsEnabled: false, silentDesktopNotifications: true })
    saveSettings({ ...defaultSettings, membershipSounds: false, relayPolicy: 'direct', turnUrl: 'turn:host.test', turnUsername: 'user', turnPassword: 'secret', messageSoundEnabled: false, inAppNotificationsEnabled: false, desktopNotificationsEnabled: true, silentDesktopNotifications: false })
    expect(readSettings()).toMatchObject({ membershipSounds: false, relayPolicy: 'direct', turnPassword: '', turnUsername: '', turnUrl: '', messageSoundEnabled: false, inAppNotificationsEnabled: false, desktopNotificationsEnabled: true, silentDesktopNotifications: false })
  })

  it('defaults legacy or invalid voice thresholds without discarding other preferences', () => {
    expect(defaultSettings.speakingThresholdDbfs).toBe(-38)
    for (const speakingThresholdDbfs of [undefined, -61, -19, -38.5, '-40', null]) {
      localStorage.setItem('meshchat.settings.v1', JSON.stringify({ inputVolume: 0.7, speakingThresholdDbfs }))
      expect(readSettings()).toMatchObject({ inputVolume: 0.7, speakingThresholdDbfs: -38 })
    }
    expect(client.store.getState().settings.speakingThresholdDbfs).toBe(-38)
  })

  it('applies and persists only the speaking threshold in a connected room', async () => {
    await enter()
    const mesh = client.store.getState().mesh!
    const updateThreshold = vi.spyOn(mesh, 'setSpeakingThreshold')
    const updateSettings = vi.spyOn(mesh, 'setSettings')
    const microphone = vi.spyOn(mesh, 'startMicrophone')
    const socket = FakeSocket.latest
    client.setSpeakingThreshold(-60)
    expect(updateThreshold).toHaveBeenCalledExactlyOnceWith(-60)
    expect(readSettings().speakingThresholdDbfs).toBe(-60)
    client.setSpeakingThreshold(-20)
    client.setSpeakingThreshold(-19)
    expect(updateThreshold).toHaveBeenCalledTimes(2)
    expect(readSettings().speakingThresholdDbfs).toBe(-20)
    expect(updateSettings).not.toHaveBeenCalled()
    expect(microphone).not.toHaveBeenCalled()
    expect(FakeSocket.latest).toBe(socket)
    expect(socket.close).not.toHaveBeenCalled()
  })

  it('accepts same-site invitations and rejects unrelated origins', () => {
    expect(parseRoomId('https://mesh.test/room/room123')).toBe('room123')
    expect(parseRoomId('https://another.test/room/room123')).toBeNull()
    expect(parseRoomId('  room123  ')).toBe('room123')
  })
})
