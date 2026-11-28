import { imageLimits, messageIdPattern, validateReceivedImage } from './imageFiles'
import type { ImageAttachment, ImageTransferIssue } from './types'

export const FILE_CHANNEL = 'meshchat-files'
export const fileTransferLimits = { header: 23, chunk: 12 * 1024, high: 256 * 1024, low: 64 * 1024,
  idle: 30_000, duration: 120_000, receiving: 8_000_000, concurrent: 2, queued: 40 } as const
const { header, chunk, high, low, idle, duration } = fileTransferLimits
const minChunk = 1024

function encode(id: string, index: number, total: number, payload: ArrayBuffer) {
  const buffer = new ArrayBuffer(header + payload.byteLength)
  const view = new DataView(buffer)
  view.setUint8(0, 1)
  const hex = id.replace(/-/g, '')
  for (let i = 0; i < 16; i++) view.setUint8(i + 1, parseInt(hex.slice(i * 2, i * 2 + 2), 16))
  view.setUint16(17, index)
  view.setUint16(19, total)
  view.setUint16(21, payload.byteLength)
  new Uint8Array(buffer, header).set(new Uint8Array(payload))
  return buffer
}

function decode(buffer: unknown) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength <= header || buffer.byteLength > header + chunk) return
  const view = new DataView(buffer)
  if (view.getUint8(0) !== 1 || view.getUint16(21) !== buffer.byteLength - header) return
  let hex = ''
  for (let i = 1; i <= 16; i++) hex += view.getUint8(i).toString(16).padStart(2, '0')
  const id = hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20)
  return { id, index: view.getUint16(17), total: view.getUint16(19), payload: new Uint8Array(buffer, header) }
}

interface Outgoing {
  peer: FilePeer
  image: ImageAttachment
  blob(): Blob | undefined
  update(progress: number, issue?: ImageTransferIssue): void
  controller: AbortController
  timer: ReturnType<typeof setTimeout>
}
interface Incoming {
  image: ImageAttachment
  parts: Uint8Array<ArrayBuffer>[]
  bytes: number
  chunkSize?: number
  lastProgress: number
  idle: ReturnType<typeof setTimeout>
  deadline: ReturnType<typeof setTimeout>
}
interface FilePeer {
  id: string
  channel: RTCDataChannel
  maxSize(): number | undefined
  incoming: Map<string, Incoming>
  wake?: () => void
}

export class RoomFiles {
  private peers = new Map<string, FilePeer>()
  private queue: Outgoing[] = []
  private sending = new Map<FilePeer, Outgoing>()
  private reserved = 0
  private closed = false

  constructor(private events: {
    changed(): void
    progress(peer: string, id: string, progress: number): void
    received(peer: string, id: string, blob?: Blob, issue?: ImageTransferIssue): void
  }) {}

  ready(id: string) { return this.peers.get(id)?.channel.readyState === 'open' }

  bind(id: string, channel: RTCDataChannel, maxSize: () => number | undefined) {
    if (this.closed || this.peers.has(id) || channel.label !== FILE_CHANNEL || !channel.ordered ||
      channel.maxPacketLifeTime != null || channel.maxRetransmits != null) { channel.close(); return }
    const peer: FilePeer = { id, channel, maxSize, incoming: new Map() }
    this.peers.set(id, peer)
    channel.binaryType = 'arraybuffer'
    channel.bufferedAmountLowThreshold = low
    channel.onopen = () => { this.pump(); this.events.changed() }
    channel.onbufferedamountlow = () => peer.wake?.()
    channel.onmessage = event => this.receive(peer, event.data)
    channel.onerror = channel.onclose = () => this.remove(id)
    if (channel.readyState === 'open') this.events.changed()
  }

  expect(id: string, image: ImageAttachment) {
    const peer = this.peers.get(id)
    if (!peer || peer.channel.readyState !== 'open') return false
    if (peer.incoming.size || this.reserved + image.size > fileTransferLimits.receiving) return false
    const finish = () => this.finish(peer, image.id, undefined, 'timeout')
    peer.incoming.set(image.id, { image, parts: [], bytes: 0, lastProgress: 0,
      idle: setTimeout(finish, idle), deadline: setTimeout(finish, duration) })
    this.reserved += image.size
    return true
  }

  receiveFailed(id: string, message: string, issue: ImageTransferIssue) {
    const peer = this.peers.get(id)
    if (peer) this.finish(peer, message, undefined, issue)
  }

  private receive(peer: FilePeer, data: unknown) {
    const packet = decode(data)
    if (!packet) return
    const transfer = peer.incoming.get(packet.id)
    if (!transfer || transfer.bytes === transfer.image.size) return
    const length = packet.payload.byteLength
    transfer.chunkSize ??= length
    const size = transfer.chunkSize
    const total = Math.ceil(transfer.image.size / size)
    if (packet.index !== transfer.parts.length || packet.total !== total || packet.index >= total ||
      (total > 1 && size < minChunk) || length !== Math.min(size, transfer.image.size - transfer.bytes)) {
      this.finish(peer, packet.id, undefined, 'invalid')
      return
    }
    transfer.parts.push(packet.payload)
    transfer.bytes += length
    clearTimeout(transfer.idle)
    transfer.idle = setTimeout(() => this.finish(peer, packet.id, undefined, 'timeout'), idle)
    const progress = transfer.bytes / transfer.image.size
    if (progress - transfer.lastProgress >= 0.05 || progress === 1) {
      transfer.lastProgress = progress
      this.events.progress(peer.id, packet.id, progress)
    }
    if (transfer.bytes === transfer.image.size) {
      const blob = new Blob(transfer.parts, { type: transfer.image.mimeType })
      transfer.parts = []
      void validateReceivedImage(blob, transfer.image).then(valid => {
        if (peer.incoming.get(packet.id) === transfer) this.finish(peer, packet.id, valid ? blob : undefined, valid ? undefined : 'invalid')
      })
    }
  }

  private finish(peer: FilePeer, id: string, blob?: Blob, issue?: ImageTransferIssue) {
    const transfer = peer.incoming.get(id)
    if (!transfer) return
    peer.incoming.delete(id)
    this.reserved -= transfer.image.size
    clearTimeout(transfer.idle)
    clearTimeout(transfer.deadline)
    this.events.received(peer.id, id, blob, issue)
  }

  send(id: string, image: ImageAttachment, blob: Outgoing['blob'], update: Outgoing['update']) {
    const peer = this.peers.get(id)
    if (!peer || peer.channel.readyState !== 'open') { update(0, 'closed'); return }
    if (!messageIdPattern.test(image.id) || image.size < 1 || image.size > imageLimits.send ||
      this.queue.length >= fileTransferLimits.queued || this.queue.filter(job => job.peer === peer).length >= 4) {
      update(0, 'busy')
      return
    }
    const controller = new AbortController()
    const job: Outgoing = { peer, image, blob, update, controller, timer: setTimeout(() => {
      const index = this.queue.indexOf(job)
      if (index >= 0) { this.queue.splice(index, 1); job.update(0, 'timeout') }
      controller.abort('timeout')
    }, duration) }
    this.queue.push(job)
    this.pump()
  }

  private pump() {
    while (!this.closed && this.sending.size < fileTransferLimits.concurrent) {
      const index = this.queue.findIndex(job => !this.sending.has(job.peer))
      if (index < 0) return
      const [job] = this.queue.splice(index, 1)
      this.sending.set(job.peer, job)
      void this.transmit(job).catch(() => job.update(0, job.controller.signal.reason === 'timeout' ? 'timeout' : 'closed')).finally(() => {
        clearTimeout(job.timer)
        this.sending.delete(job.peer)
        this.pump()
      })
    }
  }

  private async transmit(job: Outgoing) {
    const { peer, image, controller } = job
    const { channel } = peer
    const blob = job.blob()
    const negotiated = peer.maxSize()
    const payloadSize = Math.min(chunk, Number.isFinite(negotiated) && negotiated! > 0 ? Math.floor(negotiated!) - header : chunk)
    if (!blob || payloadSize < minChunk) { job.update(0, 'invalid'); return }
    const total = Math.ceil(blob.size / payloadSize)
    let lastProgress = 0
    for (let index = 0, offset = 0; index < total; index++, offset += payloadSize) {
      controller.signal.throwIfAborted()
      const payload = await blob.slice(offset, offset + payloadSize).arrayBuffer()
      if (channel.bufferedAmount + payload.byteLength + header > high) await this.waitForBuffer(peer, controller.signal)
      controller.signal.throwIfAborted()
      if (channel.readyState !== 'open') throw new Error()
      channel.send(encode(image.id, index, total, payload))
      const progress = Math.min(1, (offset + payload.byteLength) / blob.size)
      if (progress - lastProgress >= 0.05 || progress === 1) { lastProgress = progress; job.update(progress) }
    }
  }

  private waitForBuffer(peer: FilePeer, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      const finish = (error?: unknown) => {
        peer.wake = undefined
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
        if (error) reject(error)
        else resolve()
      }
      const abort = () => finish(signal.reason)
      const timer = setTimeout(() => finish('timeout'), idle)
      peer.wake = () => finish()
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
      else if (peer.channel.bufferedAmount <= low) finish()
    }).catch(error => {
      this.sending.get(peer)?.controller.abort(error)
      throw error
    })
  }

  remove(id: string) {
    const peer = this.peers.get(id)
    if (!peer) return
    this.peers.delete(id)
    for (const message of peer.incoming.keys()) this.finish(peer, message, undefined, 'closed')
    for (const job of this.queue.filter(job => job.peer === peer)) {
      clearTimeout(job.timer)
      job.update(0, 'closed')
    }
    this.queue = this.queue.filter(job => job.peer !== peer)
    this.sending.get(peer)?.controller.abort('closed')
    peer.channel.onopen = peer.channel.onclose = peer.channel.onerror = peer.channel.onmessage = peer.channel.onbufferedamountlow = null
    peer.channel.close()
    this.events.changed()
  }

  close() {
    this.closed = true
    for (const id of this.peers.keys()) this.remove(id)
  }
}
