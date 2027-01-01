import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RoomChat } from '../../src/client/rtc/chat'
import { assessQuality, sampleStats, type QualityHistory } from '../../src/client/rtc/diagnostics'
import { emptySnapshot, type ChatMessage, type PeerStats } from '../../src/client/rtc/types'
import { speakingFirst } from '../../src/client/components/memberDisplay'

class TestChannel {
  label = 'meshchat-chat'
  readyState: RTCDataChannelState = 'connecting'
  bufferedAmount = 0
  peer?: TestChannel
  onmessage?: (event: { data: string }) => void
  onopen?: () => void
  frames: string[] = []
  send(frame: string) {
    this.frames.push(frame)
    queueMicrotask(() => this.peer?.onmessage?.({ data: frame }))
  }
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
  return { first, second }
}

describe('peer chat', () => {
  const chats: RoomChat[] = []
  function participant(id: string, incoming?: (message: ChatMessage) => void) {
    const chat = new RoomChat('room', 'room:' + id, () => {}, () => {}, incoming)
    chats.push(chat)
    return chat
  }

  beforeEach(() => vi.stubGlobal('window', globalThis))
  afterEach(() => {
    chats.splice(0).forEach(chat => chat.close())
    vi.useRealTimers()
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

  it('reports only new remote live messages once, excluding history, local sends and ACKs', async () => {
    const localEvent = vi.fn()
    const incoming = vi.fn()
    const a = participant('a', localEvent), b = participant('b', incoming)
    a.send('history', 'Alice')
    const { first, second } = connect(a, 'room:a', b, 'room:b')
    await vi.waitFor(() => expect(b.list).toHaveLength(1))
    expect(incoming).not.toHaveBeenCalled()
    a.send('live', 'Alice')
    const frame = first.frames.find(value => JSON.parse(value).type === 'chat.message')!
    second.onmessage?.({ data: frame })
    await vi.waitFor(() => expect(a.list.at(-1)?.receivedBy).toEqual(['room:b']))
    expect(incoming).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ senderId: 'room:a', content: 'live' }))
    expect(localEvent).not.toHaveBeenCalled()
  })

  it('throttles typing, derives sender identity from the channel and expires remote indicators', async () => {
    vi.useFakeTimers()
    const a = participant('a'), b = participant('b'), c = participant('c')
    const { first, second } = connect(a, 'room:a', b, 'room:b')
    connect(c, 'room:c', b, 'room:b')
    const typing = () => first.frames.map(frame => JSON.parse(frame)).filter(frame => frame.type === 'chat.typing')
    a.setTyping(true)
    for (let i = 0; i < 20; i++) a.setTyping(true)
    c.setTyping(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(typing()).toEqual([{ type: 'chat.typing', roomId: 'room', isTyping: true }])
    expect(b.typingUsers).toEqual(['room:a', 'room:c'])
    await vi.advanceTimersByTimeAsync(1250)
    a.setTyping(true)
    expect(typing().map(frame => frame.isTyping)).toEqual([true, true])
    await vi.advanceTimersByTimeAsync(1800)
    expect(typing().at(-1)?.isTyping).toBe(false)
    expect(b.typingUsers).toEqual([])
    second.onmessage?.({ data: JSON.stringify({ type: 'chat.typing', roomId: 'room', isTyping: true, userId: 'room:forged' }) })
    expect(b.typingUsers).toEqual(['room:a'])
    await vi.advanceTimersByTimeAsync(3000)
    expect(b.typingUsers).toEqual([])
    a.setTyping(true)
    await vi.advanceTimersByTimeAsync(0)
    b.remove('room:a')
    expect(b.typingUsers).toEqual([])
    expect(b.list).toEqual([])
    expect(first.frames.map(frame => JSON.parse(frame)).filter(frame => frame.type === 'chat.history.batch')
      .flatMap(frame => frame.messages)).toEqual([])
  })
})

const connected: PeerStats = { route: 'TURN Relay', quality: 'unknown', connectionState: 'connected', iceState: 'connected', speaking: false, chatReady: true }
const history = (): QualityHistory => ({ quality: 'unknown', weak: 0, normal: 0 })

describe('local connection quality', () => {
  it.each([{ rttMs: 350 }, { lossPercent: 5 }, { jitterMs: 40 }])('marks two consecutive weak samples for %o', metric => {
    const state = history()
    expect(assessQuality(state, { ...connected, ...metric })).toBe('unknown')
    expect(assessQuality(state, { ...connected, ...metric })).toBe('weak')
  })

  it('handles missing samples, disconnects and independent observers without penalizing TURN', () => {
    const first = history(), second = history()
    expect(assessQuality(first, connected)).toBe('unknown')
    const weak = { ...connected, rttMs: 400 }
    assessQuality(first, weak)
    assessQuality(first, connected)
    expect(assessQuality(first, weak)).toBe('unknown')
    expect(assessQuality(first, weak)).toBe('weak')
    expect(assessQuality(first, connected)).toBe('weak')
    const normal = { ...connected, rttMs: 30, lossPercent: 0, jitterMs: 5 }
    for (let i = 0; i < 3; i++) assessQuality(second, normal)
    expect(second.quality).toBe('good')
    expect(first.quality).toBe('weak')
    for (let i = 0; i < 2; i++) expect(assessQuality(first, normal)).toBe('weak')
    expect(assessQuality(first, normal)).toBe('good')
    assessQuality(first, weak)
    assessQuality(first, weak)
    expect(assessQuality(first, { ...weak, connectionState: 'disconnected', route: 'Reconnecting' })).toBe('unknown')
    expect(assessQuality(first, { ...weak, connectionState: 'connecting', route: 'Connecting' })).toBe('unknown')
    expect(assessQuality(first, { ...weak, connectionState: 'failed', route: 'Failed' })).toBe('unknown')
  })
})

it('locally prioritizes speakers in stable order and respects self mute', () => {
  const members = ['A', 'B', 'C', 'D', 'E'].map(id => ({ userId: id, participantId: id, username: id, muted: false }))
  const media = { ...emptySnapshot, muted: false, selfSpeaking: true, inputLevel: 0.3,
    peers: { C: { ...connected, speaking: true }, E: { ...connected, speaking: true } } }
  expect(speakingFirst(members, 'B', media).map(m => m.userId)).toEqual(['B', 'C', 'E', 'A', 'D'])
  expect(speakingFirst(members, 'B', { ...media, muted: true }).map(m => m.userId)).toEqual(['C', 'E', 'A', 'B', 'D'])
  expect(speakingFirst(members, 'B', { ...media, selfSpeaking: false }).map(m => m.userId)).toEqual(['C', 'E', 'A', 'B', 'D'])
  expect(members.map(m => m.userId)).toEqual(['A', 'B', 'C', 'D', 'E'])
})

describe('ICE diagnostics', () => {
  it('measures microphone RTP even when idle screen audio appears first in the report', async () => {
    const rows = (timestamp: number, bytesSent: number) => new Map([
      ['screen', { id: 'screen', type: 'outbound-rtp', kind: 'audio', mid: '3', timestamp, bytesSent: 0 }],
      ['mic', { id: 'mic', type: 'outbound-rtp', kind: 'audio', mid: '0', timestamp, bytesSent }],
    ]);
    let report = rows(1000, 100);
    const pc = { connectionState: 'connected', iceConnectionState: 'completed', getStats: async () => report };
    const microphone = { mid: '0' } as RTCRtpTransceiver;
    const previous = {};
    await sampleStats(pc as unknown as RTCPeerConnection, previous, microphone);
    report = rows(2000, 4100);
    expect(await sampleStats(pc as unknown as RTCPeerConnection, previous, microphone)).toMatchObject({ bitrateKbps: 32 });
  });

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
