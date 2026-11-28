import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RoomChat } from '../../src/client/rtc/chat'
import { fileTransferLimits } from '../../src/client/rtc/fileTransfer'
import { imageDigest, inspectImage, parseAttachment, type PreparedImage } from '../../src/client/rtc/imageFiles'
import { bitrateLimit, limitBitrate } from '../../src/client/rtc/diagnostics'
import { defaultSettings, type PeerStats } from '../../src/client/rtc/types'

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
    const big = new File([new Uint8Array(20_000_001)], 'large.png', { type: 'image/png' })
    await expect(inspectImage(big)).rejects.toThrow('20 MB')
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
  it.each([['economy', 16], ['standard', 24], ['clear', 32], ['high', 48], ['custom', 16], ['custom', 32], ['custom', 64]] as const)(
    'sets %s to %i Kbps in bit/s', (bitrate, expected) => {
      expect(bitrateLimit({ ...defaultSettings, bitrate, customKbps: expected }, stats)).toBe(expected * 1000)
    },
  )

  it('retains the adaptive cap when loss or available bandwidth changes', () => {
    expect(bitrateLimit(defaultSettings, stats)).toBe(32000)
    expect(bitrateLimit(defaultSettings, { ...stats, rttMs: 200 })).toBe(24000)
    expect(bitrateLimit(defaultSettings, { ...stats, lossPercent: 8 })).toBe(16000)
    expect(bitrateLimit(defaultSettings, { ...stats, outgoingKbps: 36 })).toBe(23400)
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
    await Promise.all([16, 32, 64].map(customKbps => limitBitrate(sender, { ...defaultSettings, bitrate: 'custom', customKbps }, stats)))
    expect(caps).toEqual([16000, 32000, 64000])
  })
})
