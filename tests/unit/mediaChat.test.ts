import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RoomChat } from '../../src/client/rtc/chat'
import { fileTransferLimits } from '../../src/client/rtc/fileTransfer'
import { imageDigest, inspectImage, parseAttachment, type PreparedImage } from '../../src/client/rtc/imageFiles'
import { bitrateLimit, limitBitrate } from '../../src/client/rtc/diagnostics'
import { defaultSettings, type PeerStats } from '../../src/client/rtc/types'
import { attachments, parseRichSegments, type ComposerSegment } from '../../src/client/rtc/chatSegments'
import { emojiKey, memeCapacity, orderRecent, type RecentEmoji } from '../../src/client/state/customEmojis'
import { readSettings } from '../../src/client/state/preferences'

class TestChannel {
  peer?: TestChannel
  readyState: RTCDataChannelState = 'connecting'
  ordered = true
  maxRetransmits = null
  maxPacketLifeTime = null
  bufferedAmount = 0
  bufferedAmountLowThreshold = 0
  frames: (string | ArrayBuffer)[] = []
  held: ArrayBuffer[] = []
  hold = false
  mutate?: (data: ArrayBuffer) => void
  onmessage?: (event: { data: string | ArrayBuffer }) => void
  onopen?: () => void
  onclose?: () => void
  onbufferedamountlow?: () => void

  constructor(readonly label: string) {}
  send(data: string | ArrayBuffer) {
    this.frames.push(data)
    if (typeof data === 'string') { this.deliver(data); return }
    this.mutate?.(data)
    if (this.hold) { this.held.push(data); this.bufferedAmount += data.byteLength }
    else this.deliver(data)
  }
  deliver(data: string | ArrayBuffer) {
    queueMicrotask(() => this.peer?.onmessage?.({ data }))
  }
  drain() {
    this.hold = false
    for (const data of this.held.splice(0)) this.deliver(data)
    this.bufferedAmount = 0
    this.onbufferedamountlow?.()
  }
  close() {
    if (this.readyState === 'closed') return
    this.readyState = 'closed'
    this.onclose?.()
    this.peer?.close()
  }
}

const casts = (channel: TestChannel) => channel as unknown as RTCDataChannel
function connect(a: RoomChat, aId: string, b: RoomChat, bId: string, maxSize = 4200) {
  const chats = [new TestChannel('meshchat-chat'), new TestChannel('meshchat-chat')]
  const files = [new TestChannel('meshchat-files'), new TestChannel('meshchat-files')]
  for (const [left, right] of [chats, files]) { left.peer = right; right.peer = left }
  a.bind(bId, casts(chats[0]))
  b.bind(aId, casts(chats[1]))
  a.bindFiles(bId, casts(files[0]), () => maxSize)
  b.bindFiles(aId, casts(files[1]), () => maxSize)
  for (const channel of [...chats, ...files]) { channel.readyState = 'open'; channel.onopen?.() }
  return { chats, files }
}
const control = (channel: TestChannel, type: string) => channel.frames.filter(data => typeof data === 'string' && JSON.parse(data).type === type)
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1])
function image(size = 24): PreparedImage {
  const bytes = new Uint8Array(size)
  bytes.set(png)
  return { blob: new Blob([bytes], { type: 'image/png' }), fileName: 'sample.png', mimeType: 'image/png', width: 1, height: 1, size }
}
const text = (text: string): ComposerSegment => ({ type: 'text', text })
const picture = (size = 24, presentation: 'inline' | 'block' = 'block'): Extract<ComposerSegment, { type: 'image' }> =>
  ({ type: 'image', presentation, image: image(size) })

describe('room attachments over separate channels', () => {
  const rooms: RoomChat[] = []
  function room(id: string, onMessage = vi.fn()) {
    const chat = new RoomChat('room', 'room:' + id, () => {}, () => {}, onMessage)
    rooms.push(chat)
    return chat
  }
  beforeEach(() => {
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1, height: 1, close() {} })))
  })
  afterEach(() => {
    for (const chat of rooms.splice(0)) chat.close()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('assembles bounded chunks with backpressure and ACKs after verified decoding', async () => {
    const onMessage = vi.fn()
    const a = room('a'), b = room('b', onMessage)
    const { chats, files } = connect(a, 'room:a', b, 'room:b')
    files[0].hold = true
    const attachment = image(390_000)
    await a.sendImage(attachment, 'Alice')
    await vi.waitFor(() => expect(files[0].bufferedAmount).toBeGreaterThan(fileTransferLimits.high - 4200))
    expect(files[0].bufferedAmount).toBeLessThanOrEqual(fileTransferLimits.high)
    const message = b.list[0]
    expect(message.imageTransfer?.state).toBe('receiving')
    expect(b.imageBlob(message.id)).toBeUndefined()
    expect(control(chats[1], 'chat.ack')).toHaveLength(0)
    expect(onMessage).not.toHaveBeenCalled()
    a.send('text while the file channel is paused', 'Alice')
    await vi.waitFor(() => expect(b.list).toHaveLength(2))
    files[0].drain()
    await vi.waitFor(() => expect(a.list.find(entry => entry.id === message.id)?.receivedBy).toEqual(['room:b']))
    expect(await imageDigest(b.imageBlob(message.id)!)).toBe(await imageDigest(attachment.blob))
    expect(files[0].frames.length).toBeGreaterThan(1)
    expect(files[0].frames.every(data => data instanceof ArrayBuffer && data.byteLength <= 4200)).toBe(true)
    const frame = control(chats[0], 'chat.message')[0] as string
    expect(JSON.parse(frame).message).toMatchObject({ type: 'image', content: '', image: { size: attachment.size } })
    chats[0].deliver(frame)
    await vi.waitFor(() => expect(control(chats[1], 'chat.ack')).toHaveLength(3))
    expect(onMessage.mock.calls.filter(([entry]) => entry.type === 'image')).toHaveLength(1)
    b.close()
    expect(b.imageBlob(message.id)).toBeUndefined()
  })

  it('copies only 2 MB of history, preserves excess metadata, and respects privacy', async () => {
    const notify = vi.fn()
    const a = room('a'), b = room('b', notify), c = room('c')
    await a.sendImage(image(1_100_000), 'Alice')
    await a.sendImage(image(1_100_001), 'Alice')
    const { chats, files } = connect(a, 'room:a', b, 'room:b', 16_384)
    await vi.waitFor(() => expect(b.list.filter(entry => b.imageBlob(entry.id))).toHaveLength(1))
    expect(b.list).toHaveLength(2)
    expect(b.list.filter(entry => entry.imageTransfer?.state === 'unavailable')).toHaveLength(1)
    expect(notify).not.toHaveBeenCalled()
    expect(control(chats[1], 'chat.ack')).toHaveLength(0)
    expect(files[0].frames.reduce((n, data) => n + (data as ArrayBuffer).byteLength - fileTransferLimits.header, 0)).toBeLessThanOrEqual(2_000_000)
    a.shareHistory = false
    const privateLink = connect(a, 'room:a', c, 'room:c')
    await vi.waitFor(() => expect(c.syncing).toBe(false))
    expect(c.list).toHaveLength(0)
    expect(privateLink.files[0].frames).toHaveLength(0)
  })

  it('keeps messages for evicted attachments while bounding the room cache', async () => {
    const a = room('a')
    for (let i = 0; i < 7; i++) await a.sendImage(image(1_900_000), 'Alice')
    expect(a.list).toHaveLength(7)
    const cached = a.list.map(entry => a.imageBlob(entry.id)).filter(Boolean)
    expect(cached.reduce((total, blob) => total + blob!.size, 0)).toBeLessThanOrEqual(12_000_000)
    expect(a.list.filter(entry => entry.imageTransfer?.state === 'unavailable')).toHaveLength(1)
  })

  it('bounds the total attachment history received from several different peers', async () => {
    const a = room('a'), b = room('b'), newcomer = room('new')
    await a.sendImage(image(1_100_000), 'Alice')
    await b.sendImage(image(1_100_001), 'Bob')
    connect(a, 'room:a', newcomer, 'room:new', 16_384)
    connect(b, 'room:b', newcomer, 'room:new', 16_384)
    await vi.waitFor(() => {
      expect(newcomer.list).toHaveLength(2)
      expect(newcomer.list.filter(entry => newcomer.imageBlob(entry.id))).toHaveLength(1)
      expect(newcomer.list.filter(entry => entry.imageTransfer?.state === 'unavailable')).toHaveLength(1)
    })
  })

  it('rejects an altered payload and does not acknowledge it', async () => {
    const a = room('a'), b = room('b')
    const { chats, files } = connect(a, 'room:a', b, 'room:b')
    files[0].mutate = data => { new Uint8Array(data)[data.byteLength - 1] ^= 1 }
    await a.sendImage(image(4900), 'Alice')
    await vi.waitFor(() => expect(b.list[0]?.imageTransfer).toMatchObject({ state: 'failed', issue: 'invalid' }))
    expect(control(chats[1], 'chat.ack')).toHaveLength(0)
    expect(b.imageBlob(b.list[0].id)).toBeUndefined()
  })

  it('sends an ordered mixed message with independent attachments and acknowledges it only after the last image', async () => {
    const notify = vi.fn()
    const a = room('a'), b = room('b', notify)
    const { chats, files } = connect(a, 'room:a', b, 'room:b')
    let chunks = 0
    files[0].mutate = () => { if (++chunks === 2) files[0].hold = true }
    await a.sendRich([text('before 🙂'), picture(24, 'inline'), text('between'), picture(25), text('after')], 'Alice')
    await vi.waitFor(() => expect(files[0].held).toHaveLength(1))
    const entry = b.list[0]
    const [meme, photo] = attachments(entry)
    expect(new Set([entry.id, meme.id, photo.id]).size).toBe(3)
    expect(entry.segments?.map(part => part.type === 'text' ? part.text : part.presentation))
      .toEqual(['before 🙂', 'inline', 'between', 'block', 'after'])
    expect(b.imageBlob(meme.id)?.size).toBe(24)
    expect(b.imageBlob(photo.id)).toBeUndefined()
    expect(control(chats[1], 'chat.ack')).toHaveLength(0)
    expect(notify).not.toHaveBeenCalled()
    const wire = JSON.parse(control(chats[0], 'chat.message')[0] as string)
    expect(wire.message.content).toBeUndefined()
    expect(wire.message.segments[1].image.blob).toBeUndefined()
    files[0].drain()
    await vi.waitFor(() => expect(a.list[0].receivedBy).toEqual(['room:b']))
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: entry.id, content: 'before 🙂betweenafter' }))
    expect(b.imageBlob(photo.id)?.size).toBe(25)
  })

  it('retains text and valid images when one attachment fails, without a whole-message ACK', async () => {
    const a = room('a'), b = room('b')
    const { chats, files } = connect(a, 'room:a', b, 'room:b')
    let chunks = 0
    files[0].mutate = data => { if (++chunks === 1) new Uint8Array(data)[data.byteLength - 1] ^= 1 }
    await a.sendRich([picture(), text('keep me'), picture(25)], 'Alice')
    await vi.waitFor(() => {
      const entry = b.list[0]
      const [bad, good] = attachments(entry)
      expect(entry.content).toBe('keep me')
      expect(entry.attachmentTransfers?.[bad.id]).toMatchObject({ state: 'failed', issue: 'invalid' })
      expect(b.imageBlob(bad.id)).toBeUndefined()
      expect(b.imageBlob(good.id)?.size).toBe(25)
    })
    expect(control(chats[1], 'chat.ack')).toHaveLength(0)
    expect(a.list[0].receivedBy).toEqual([])
  })

  it('keeps live attachment offers when history is requested before the file channel opens', async () => {
    const a = room('a'), b = room('b')
    const { chats, files } = connect(a, 'room:a', b, 'room:b')
    files[1].readyState = 'connecting'
    await a.sendRich([text('live'), picture()], 'Alice')
    chats[0].onmessage?.({ data: JSON.stringify({ type: 'chat.history.request', roomId: 'room', requesterId: 'room:b', limit: 10 }) })
    a.shareHistory = false
    files[1].readyState = 'open'
    files[1].onopen?.()
    await vi.waitFor(() => expect(a.list[0].receivedBy).toEqual(['room:b']))
    expect(b.imageBlob(attachments(b.list[0])[0].id)?.size).toBe(24)
  })

  it('shares rich and legacy history while budgeting each attachment and skipping notifications', async () => {
    const notify = vi.fn()
    const a = room('a'), b = room('b', notify)
    a.send('legacy text', 'Alice')
    await a.sendImage(image(24), 'Alice')
    await a.sendRich([picture(1_100_000), text('mixed history'), picture(1_100_000)], 'Alice')
    const { chats } = connect(a, 'room:a', b, 'room:b', 16_384)
    await vi.waitFor(() => {
      expect(b.list.map(entry => entry.type).sort()).toEqual(['image', 'rich', 'text'])
      const rich = b.list.find(entry => entry.type === 'rich')!
      const [first, second] = attachments(rich)
      expect(b.imageBlob(first.id)?.size).toBe(1_100_000)
      expect(rich.attachmentTransfers?.[second.id]?.state).toBe('unavailable')
      expect(b.imageBlob(b.list.find(entry => entry.type === 'image')!.id)?.size).toBe(24)
    })
    expect(control(chats[1], 'chat.ack')).toHaveLength(0)
    expect(notify).not.toHaveBeenCalled()
  })

  it('rejects duplicate attachment IDs and invalid mixed messages before publishing', async () => {
    const a = room('a')
    const id = crypto.randomUUID()
    const item = { type: 'image', presentation: 'inline', image: { id, ...image(), digest: 'a'.repeat(64) } }
    expect(parseRichSegments([item, item], crypto.randomUUID())).toBeUndefined()
    expect(parseRichSegments([item], id)).toBeUndefined()
    const video = picture()
    await expect(a.sendRich([{ ...video, image: { ...video.image, size: 1_024_000_000, mimeType: 'video/mp4' } }, picture()], 'Alice')).rejects.toThrow('1024 MB')
    await expect(a.sendRich([text('a'.repeat(2001)), picture()], 'Alice')).rejects.toThrow('2000')
    await expect(a.sendRich(Array.from({ length: 5 }, () => picture()), 'Alice')).rejects.toThrow('4 个附件')
    expect(a.list).toEqual([])
  })

  it('surfaces channel closure and timeout without retaining partial bytes', async () => {
    vi.useFakeTimers()
    const a = room('a'), b = room('b'), c = room('c')
    const first = connect(a, 'room:a', b, 'room:b')
    const second = connect(a, 'room:a', c, 'room:c')
    first.files[0].hold = second.files[0].hold = true
    await a.sendImage(image(440_000), 'Alice')
    await vi.advanceTimersByTimeAsync(0)
    first.files[0].close()
    expect(b.list[0].imageTransfer).toMatchObject({ state: 'failed', issue: 'closed' })
    await vi.advanceTimersByTimeAsync(fileTransferLimits.idle + 100)
    expect(c.list[0].imageTransfer).toMatchObject({ state: 'failed', issue: 'timeout' })
    expect(b.imageBlob(b.list[0].id)).toBeUndefined()
    expect(c.imageBlob(c.list[0].id)).toBeUndefined()
    expect(control(second.chats[1], 'chat.ack')).toHaveLength(0)
  })

  it('rejects oversized files, SVG disguised as PNG, unsafe MIME and claimed dimensions', async () => {
    const big = new File([], 'large.png', { type: 'image/png' })
    Object.defineProperty(big, 'size', { value: 128_000_001 })
    await expect(inspectImage(big)).rejects.toThrow('128 MB')
    await expect(inspectImage(new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], 'anything.png', { type: 'image/png' }))).rejects.toThrow('JPEG')
    const id = crypto.randomUUID()
    const valid = { id, fileName: '../unsafe.svg', mimeType: 'image/png', size: 24, width: 1, height: 1, digest: 'a'.repeat(64) }
    expect(parseAttachment(valid, id)?.fileName).toMatch(/^[^/\\]+\.png$/)
    expect(parseAttachment({ ...valid, mimeType: 'image/svg+xml' }, id)).toBeUndefined()
    expect(parseAttachment({ ...valid, width: 99999 }, id)).toBeUndefined()
  })
})

const stats: PeerStats = { quality: 'good', route: 'IPv4 Direct', iceState: 'connected', connectionState: 'connected', speaking: false, chatReady: true }

describe('per-sender Opus caps', () => {
  it.each([8, 16, 32, 48, 64, 96, 128])(
    'sets the manual cap to %i Kbps in bit/s', maxBitrateKbps => {
      expect(bitrateLimit({ ...defaultSettings, bitrateMode: 'manual', maxBitrateKbps }, stats)).toBe(maxBitrateKbps * 1000)
    },
  )

  it('retains the adaptive cap when loss or available bandwidth changes', () => {
    expect(bitrateLimit(defaultSettings, stats)).toBe(32000)
    expect(bitrateLimit(defaultSettings, { ...stats, rttMs: 200 })).toBe(24000)
    expect(bitrateLimit(defaultSettings, { ...stats, lossPercent: 8 })).toBe(16000)
    expect(bitrateLimit(defaultSettings, { ...stats, outgoingKbps: 36 })).toBe(23400)
    expect(bitrateLimit({ ...defaultSettings, maxBitrateKbps: 128 }, { ...stats, rttMs: 800 })).toBe(8000)
    expect(bitrateLimit({ ...defaultSettings, maxBitrateKbps: 96 }, { ...stats, outgoingKbps: 200 })).toBe(96000)
    expect(bitrateLimit({ ...defaultSettings, maxBitrateKbps: 128 }, stats)).toBe(32000)
    expect(bitrateLimit({ ...defaultSettings, maxBitrateKbps: 128 }, { ...stats, rttMs: NaN, lossPercent: 0 })).toBe(32000)
  })

  it('pairs calls serially per sender while preserving unrelated encoding parameters', async () => {
    const caps: number[] = []
    let written = 0
    let pending = false
    const sender = {
      track: {},
      getParameters() {
        expect(pending).toBe(false)
        return { transactionId: 't', encodings: [{ maxBitrate: written, priority: 'high' }], codecs: [] }
      },
      async setParameters(params: RTCRtpSendParameters) {
        expect(pending).toBe(false)
        pending = true
        await Promise.resolve()
        expect(params.transactionId).toBe('t')
        expect(params.encodings[0].priority).toBe('high')
        written = params.encodings[0].maxBitrate!
        caps.push(written)
        pending = false
      },
    } as unknown as RTCRtpSender
    await Promise.all([16, 32, 64].map(maxBitrateKbps => limitBitrate(sender, { ...defaultSettings, bitrateMode: 'manual', maxBitrateKbps }, stats)))
    expect(caps).toEqual([16000, 32000, 64000])
  })
})

describe('local emoji and bitrate preferences', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('ranks Unicode and custom memes together by use count and timestamp and enforces both storage limits', () => {
    const records: RecentEmoji[] = [
      { type: 'unicode', emoji: '🐱', usageCount: 1, lastUsedAt: 3 },
      { type: 'custom', customEmojiId: 'meme', usageCount: 2, lastUsedAt: 1 },
      { type: 'unicode', emoji: '🔥', usageCount: 2, lastUsedAt: 2 },
    ]
    expect(orderRecent(records).map(emojiKey)).toEqual(['u:🔥', 'c:meme', 'u:🐱'])
    expect(memeCapacity(Array.from({ length: 40 }, () => ({ size: 1 })))).toMatch('40')
    expect(memeCapacity([{ size: 128_000_000 }, { size: 128_000_000 }])).toMatch('256 MB')
    expect(memeCapacity([{ size: 128_000 }], 128_000)).toBeUndefined()
  })

  it.each([
    ['adaptive', 999, 'adaptive', 32], ['economy', 0, 'manual', 16], ['standard', 0, 'manual', 24],
    ['clear', 0, 'manual', 32], ['high', 0, 'manual', 48], ['custom', 999, 'manual', 128], ['custom', 1, 'manual', 8],
  ] as const)('migrates %s while retaining unrelated options', (bitrate, customKbps, mode, cap) => {
    const setItem = vi.fn()
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ bitrate, customKbps, inputVolume: 1.5, turnPassword: 'old-secret' }), setItem })
    expect(readSettings()).toMatchObject({ bitrateMode: mode, maxBitrateKbps: cap, inputVolume: 1.5, turnPassword: '' })
    const written = JSON.parse(setItem.mock.calls[0][1])
    expect(written).toMatchObject({ bitrateMode: mode, maxBitrateKbps: cap, inputVolume: 1.5 })
    expect(written).not.toHaveProperty('bitrate')
    expect(written).not.toHaveProperty('customKbps')
    expect(written).not.toHaveProperty('turnPassword')
  })
})
