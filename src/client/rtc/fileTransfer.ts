import { mediaLimit, messageIdPattern, validateReceivedImage, videoLimit } from './imageFiles'
import type { ImageAttachment, ImageTransferIssue } from './types'

export const FILE_CHANNEL = 'meshchat-files'
export const fileTransferLimits = { header: 23, chunk: 12 * 1024, high: 256 * 1024, low: 64 * 1024,
  idle: 30_000, duration: 120_000, receiving: videoLimit * 2, concurrent: 2, queued: 40 } as const
const { header, chunk, high, low, idle, duration } = fileTransferLimits
const minChunk = 1024
const diskThreshold = 16_000_000
const diskWindow = 256
export const transferDuration = (size: number) => duration + Math.ceil(size / 32768) * 1000
const diskFiles = new WeakMap<Blob, () => void>()
export function releaseReceivedFile(blob: Blob) { diskFiles.get(blob)?.(); diskFiles.delete(blob) }

async function openTemporaryFile() {
  const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('meshchat-transfers', { create: true })
  const name = crypto.randomUUID()
  const remove = () => { void directory.removeEntry(name).catch(() => {}) }
  try {
    const handle = await directory.getFileHandle(name, { create: true })
    const writer = await handle.createWritable()
    return { handle, writer, remove }
  } catch (error) { remove(); throw error }
}

function encode(id: string, index: number, total: number, payload: ArrayBuffer) {
  const wide = total > 65535
  const prefix = wide ? header + 4 : header
  const buffer = new ArrayBuffer(prefix + payload.byteLength)
  const view = new DataView(buffer)
  view.setUint8(0, wide ? 2 : 1)
  const hex = id.replace(/-/g, '')
  for (let i = 0; i < 16; i++) view.setUint8(i + 1, parseInt(hex.slice(i * 2, i * 2 + 2), 16))
  if (wide) { view.setUint32(17, index); view.setUint32(21, total) }
  else { view.setUint16(17, index); view.setUint16(19, total) }
  view.setUint16(prefix - 2, payload.byteLength)
  new Uint8Array(buffer, prefix).set(new Uint8Array(payload))
  return buffer
}

function decode(buffer: unknown) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength <= header || buffer.byteLength > header + chunk + 4) return
  const view = new DataView(buffer)
  const version = view.getUint8(0)
  const prefix = version === 2 ? header + 4 : header
  if ((version !== 1 && version !== 2) || buffer.byteLength <= prefix || view.getUint16(prefix - 2) !== buffer.byteLength - prefix) return
  let hex = ''
  for (let i = 1; i <= 16; i++) hex += view.getUint8(i).toString(16).padStart(2, '0')
  const id = hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20)
  return { id, index: version === 2 ? view.getUint32(17) : view.getUint16(17),
    total: version === 2 ? view.getUint32(21) : view.getUint16(19), payload: new Uint8Array(buffer, prefix) }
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
  packets: number
  pending: number
  storage?: Promise<Awaited<ReturnType<typeof openTemporaryFile>>>
  writes: Promise<void>
  idle: ReturnType<typeof setTimeout>
  deadline: ReturnType<typeof setTimeout>
}
interface FilePeer {
  id: string
  channel: RTCDataChannel
  maxSize(): number | undefined
  incoming: Map<string, Incoming>
  wake?: () => void
  credit?: { id: string; bytes: number; wake?: () => void }
}

function acknowledge(id: string, bytes: number) {
  const buffer = new ArrayBuffer(21)
  const view = new DataView(buffer)
  view.setUint8(0, 3)
  const hex = id.replace(/-/g, '')
  for (let i = 0; i < 16; i++) view.setUint8(i + 1, parseInt(hex.slice(i * 2, i * 2 + 2), 16))
  view.setUint32(17, bytes)
  return buffer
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
    if (peer.incoming.size || image.size < 1 || image.size > mediaLimit(image.mimeType) || this.reserved + image.size > fileTransferLimits.receiving) return false
    const finish = () => this.finish(peer, image.id, undefined, 'timeout')
    const storage = image.size > diskThreshold ? openTemporaryFile() : undefined
    peer.incoming.set(image.id, { image, parts: [], bytes: 0, lastProgress: 0, pending: 0, packets: 0, storage, writes: Promise.resolve(),
      idle: setTimeout(finish, idle), deadline: setTimeout(finish, transferDuration(image.size)) })
    void storage?.catch(() => this.finish(peer, image.id, undefined, 'busy'))
    this.reserved += image.size
    return true
  }

  receiveFailed(id: string, message: string, issue: ImageTransferIssue) {
    const peer = this.peers.get(id)
    if (peer) this.finish(peer, message, undefined, issue)
  }

  private receive(peer: FilePeer, data: unknown) {
    if (data instanceof ArrayBuffer && data.byteLength === 21 && new DataView(data).getUint8(0) === 3) {
      const credit = peer.credit
      if (!credit) return
      const bytes = new DataView(data).getUint32(17)
      const expected = new Uint8Array(acknowledge(credit.id, bytes))
      if (new Uint8Array(data).every((value, index) => value === expected[index])) {
        credit.bytes = Math.max(credit.bytes, bytes)
        credit.wake?.()
      }
      return
    }
    const packet = decode(data)
    if (!packet) return
    const transfer = peer.incoming.get(packet.id)
    if (!transfer || transfer.bytes === transfer.image.size) return
    const length = packet.payload.byteLength
    transfer.chunkSize ??= length
    const size = transfer.chunkSize
    const total = Math.ceil(transfer.image.size / size)
    if (packet.index !== transfer.packets || packet.total !== total || packet.index >= total ||
      (total > 1 && size < minChunk) || length !== Math.min(size, transfer.image.size - transfer.bytes)) {
      this.finish(peer, packet.id, undefined, 'invalid')
      return
    }
    transfer.packets++
    if (transfer.storage) {
      transfer.pending += length
      if (transfer.pending > 32_000_000) { this.finish(peer, packet.id, undefined, 'busy'); return }
      const storage = transfer.storage
      const written = transfer.bytes + length
      transfer.writes = transfer.writes.then(async () => {
        if (peer.incoming.get(packet.id) === transfer) {
          await (await storage).writer.write(packet.payload)
          if ((packet.index + 1) % diskWindow === 0 && peer.channel.readyState === 'open') {
            peer.channel.send(acknowledge(packet.id, written))
          }
        }
        transfer.pending -= length
      }).catch(() => this.finish(peer, packet.id, undefined, 'busy'))
    } else transfer.parts.push(packet.payload)
    transfer.bytes += length
    clearTimeout(transfer.idle)
    transfer.idle = setTimeout(() => this.finish(peer, packet.id, undefined, 'timeout'), idle)
    const progress = transfer.bytes / transfer.image.size
    if (progress - transfer.lastProgress >= 0.05 || progress === 1) {
      transfer.lastProgress = progress
      this.events.progress(peer.id, packet.id, progress)
    }
    if (transfer.bytes === transfer.image.size) {
      clearTimeout(transfer.idle)
      void this.complete(peer, transfer)
    }
  }

  private async complete(peer: FilePeer, transfer: Incoming) {
    const { image } = transfer
    try {
      await transfer.writes
      if (peer.incoming.get(image.id) !== transfer) return
      const storage = await transfer.storage
      let blob: Blob
      if (storage) {
        await storage.writer.close()
        const file = await storage.handle.getFile()
        blob = file.slice(0, file.size, image.mimeType)
        diskFiles.set(blob, storage.remove)
      } else blob = new Blob(transfer.parts, { type: image.mimeType })
      transfer.parts = []
      const valid = await validateReceivedImage(blob, image)
      if (valid && peer.incoming.get(image.id) === transfer) this.finish(peer, image.id, blob)
      else { releaseReceivedFile(blob); this.finish(peer, image.id, undefined, 'invalid') }
    } catch { this.finish(peer, image.id, undefined, 'invalid') }
  }

  private finish(peer: FilePeer, id: string, blob?: Blob, issue?: ImageTransferIssue) {
    const transfer = peer.incoming.get(id)
    if (!transfer) return
    peer.incoming.delete(id)
    this.reserved -= transfer.image.size
    clearTimeout(transfer.idle)
    clearTimeout(transfer.deadline)
    if (!blob && transfer.storage) {
      void transfer.storage.then(async file => { await file.writer.abort().catch(() => {}); file.remove() }).catch(() => {})
    }
    this.events.received(peer.id, id, blob, issue)
  }

  send(id: string, image: ImageAttachment, blob: Outgoing['blob'], update: Outgoing['update']) {
    const peer = this.peers.get(id)
    if (!peer || peer.channel.readyState !== 'open') { update(0, 'closed'); return }
    if (!messageIdPattern.test(image.id) || image.size < 1 || image.size > mediaLimit(image.mimeType) ||
      this.queue.length >= fileTransferLimits.queued || this.queue.filter(job => job.peer === peer).length >= 4) {
      update(0, 'busy')
      return
    }
    const controller = new AbortController()
    const job: Outgoing = { peer, image, blob, update, controller, timer: setTimeout(() => {
      const index = this.queue.indexOf(job)
      if (index >= 0) { this.queue.splice(index, 1); job.update(0, 'timeout') }
      controller.abort('timeout')
    }, transferDuration(image.size)) }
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
        job.peer.credit = undefined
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
    const maxSize = Number.isFinite(negotiated) && negotiated! > 0 ? Math.floor(negotiated!) : chunk + header + 4
    const narrowPayload = Math.min(chunk, maxSize - header)
    const payloadSize = blob && Math.ceil(blob.size / narrowPayload) > 65535 ? Math.min(chunk, maxSize - header - 4) : narrowPayload
    if (!blob || payloadSize < minChunk) { job.update(0, 'invalid'); return }
    const total = Math.ceil(blob.size / payloadSize)
    const disk = blob.size > diskThreshold
    const credit = disk ? { id: image.id, bytes: 0 } : undefined
    peer.credit = credit
    let lastProgress = 0
    for (let index = 0, offset = 0; index < total; index++, offset += payloadSize) {
      controller.signal.throwIfAborted()
      const payload = await blob.slice(offset, offset + payloadSize).arrayBuffer()
      if (channel.bufferedAmount + payload.byteLength + header > high) await this.waitForBuffer(peer, controller.signal)
      controller.signal.throwIfAborted()
      if (channel.readyState !== 'open') throw new Error()
      channel.send(encode(image.id, index, total, payload))
      if (credit && (index + 1) % diskWindow === 0 && index + 1 < total) {
        await this.waitForDisk(credit, offset + payload.byteLength, controller)
      }
      const progress = Math.min(1, (offset + payload.byteLength) / blob.size)
      if (progress - lastProgress >= 0.05 || progress === 1) { lastProgress = progress; job.update(progress) }
    }
  }

  private waitForDisk(credit: NonNullable<FilePeer['credit']>, bytes: number, controller: AbortController) {
    return new Promise<void>((resolve, reject) => {
      const signal = controller.signal
      const finish = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', finish)
        credit.wake = undefined
        if (signal.aborted) reject(signal.reason)
        else resolve()
      }
      const timer = setTimeout(() => controller.abort('timeout'), idle)
      credit.wake = () => { if (credit.bytes >= bytes) finish() }
      signal.addEventListener('abort', finish, { once: true })
      if (signal.aborted || credit.bytes >= bytes) finish()
    })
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
