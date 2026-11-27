import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RoomChat } from '../../src/client/rtc/chat'
import { sampleStats } from '../../src/client/rtc/diagnostics'

class TestChannel {
  label = 'meshchat-chat'
  readyState: RTCDataChannelState = 'connecting'
  bufferedAmount = 0
  peer?: TestChannel
  onmessage?: (event: { data: string }) => void
  onopen?: () => void
  send(frame: string) { queueMicrotask(() => this.peer?.onmessage?.({ data: frame })) }
  close() { this.readyState = 'closed' }
}

function connect(a: RoomChat, aId: string, b: RoomChat, bId: string) {
  const first = new TestChannel(), second = new TestChannel()
  first.peer = second
  second.peer = first
  a.bind(bId, first as unknown as RTCDataChannel)
  b.bind(aId, second as unknown as RTCDataChannel)
  first.readyState = second.readyState = 'open'
  first.onopen?.()
  second.onopen?.()
}

describe('peer chat', () => {
  const chats: RoomChat[] = []
  function participant(id: string) {
    const chat = new RoomChat('room', 'room:' + id, () => {}, () => {})
    chats.push(chat)
    return chat
  }

  beforeEach(() => vi.stubGlobal('window', globalThis))
  afterEach(() => {
    chats.splice(0).forEach(chat => chat.close())
    vi.unstubAllGlobals()
  })
  it('merges overlapping history from multiple peers and confirms live messages', async () => {
    const first = participant('first'), second = participant('second'), late = participant('late')
    connect(first, 'room:first', second, 'room:second')
    first.send('实时消息 🔊', '鲸鱼')
    await vi.waitFor(() => expect(first.list[0].receivedBy).toEqual(['room:second']))
    connect(first, 'room:first', late, 'room:late')
    connect(second, 'room:second', late, 'room:late')
    await vi.waitFor(() => expect(late.syncing).toBe(false))
    expect(late.list.map(message => message.id)).toEqual([first.list[0].id])
    expect(late.list[0].content).toBe('实时消息 🔊')
  })
  it('honors history sharing preferences while keeping live chat available', async () => {
    const first = participant('first'), late = participant('late')
    first.send('历史消息', '鲸鱼')
    first.shareHistory = false
    connect(first, 'room:first', late, 'room:late')
    await vi.waitFor(() => expect(late.syncing).toBe(false))
    expect(late.list).toHaveLength(0)
    first.send('在线消息', '鲸鱼')
    await vi.waitFor(() => expect(late.list.map(m => m.content)).toEqual(['在线消息']))
  })
})

describe('ICE diagnostics', () => {
  it.each([
    ['host', 'relay', '::1', 'TURN Relay'],
    ['host', 'srflx', '2001:db8::1', 'IPv6 Direct'],
    ['srflx', 'host', '192.0.2.2', 'IPv4 Direct'],
    ['host', 'host', 'masked.local', 'Unknown'],
  ])('uses the selected pair for %s / %s / %s and omits addresses', async (localType, remoteType, address, route) => {
    const stats = new Map([
      ['transport', { type: 'transport', selectedCandidatePairId: 'selected' }],
      ['unused', { type: 'candidate-pair', state: 'succeeded', localCandidateId: 'ignored' }],
      ['ignored', { type: 'local-candidate', candidateType: 'relay' }],
      ['selected', { type: 'candidate-pair', state: 'succeeded', localCandidateId: 'local', remoteCandidateId: 'remote', currentRoundTripTime: 0.05 }],
      ['local', { type: 'local-candidate', candidateType: localType, address }],
      ['remote', { type: 'remote-candidate', candidateType: remoteType }],
    ])
    const pc = { connectionState: 'connected', iceConnectionState: 'completed', getStats: async () => stats }
    const measured = await sampleStats(pc as unknown as RTCPeerConnection, {})
    expect(measured).toMatchObject({ route, rttMs: 50 })
    expect(JSON.stringify(measured)).not.toContain(address)
  })
})
