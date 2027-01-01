import type { ChatMessage, ChatSegment, ImageAttachment, ImageTransferIssue } from './types';
import { RoomFiles, releaseReceivedFile, transferDuration } from './fileTransfer';
import { imageDigest, imageLimits, originalImageLimits, mediaLimit, messageIdPattern as UUID, parseAttachment, validateReceivedImage, type PreparedImage } from './imageFiles';
import { attachments, chatLimits, parseRichSegments, segmentText, validSegments, type ComposerSegment } from './chatSegments';

const encoder = new TextEncoder();
const MAX_FRAME = 16 * 1024;
const HISTORY_LIMIT = 100;
const HISTORY_BYTES = 256 * 1024;
const MAX_OFFERS = HISTORY_LIMIT * chatLimits.attachments + 160;
const TYPING_IDLE_MS = 1800;
const TYPING_REFRESH_MS = 1200;
const TYPING_EXPIRY_MS = 3000;
const MAX_IMAGE_CACHE = 12_000_000;
const wireSize = (value: string) => encoder.encode(value).byteLength;
type WireMessage = Omit<ChatMessage, 'receivedBy' | 'imageTransfer' | 'attachmentTransfers'>;
type HistoryEntry = { message: WireMessage; offered: ImageAttachment[] };
type Download = { image: ImageAttachment; liveSource?: string; sources: Set<string>; current?: string; timer: ReturnType<typeof setTimeout> };
type Delivery = { progress: number; requested: boolean; complete?: true; issue?: ImageTransferIssue; timer?: ReturnType<typeof setTimeout> };
const isTransferIssue = (value: unknown): value is ImageTransferIssue =>
  value === 'closed' || value === 'timeout' || value === 'invalid' || value === 'busy';

function toWire(message: WireMessage) {
  const { id, roomId, senderId, username, createdAt, type, content, image, segments } = message;
  const base = { id, roomId, senderId, username, createdAt, type };
  return type === 'rich' ? { ...base, segments } : { ...base, content, image };
}

function parseMessage(input: unknown, roomId: string): WireMessage | undefined {
  if (!input || typeof input !== 'object') return;
  const m = input as Partial<WireMessage>;
  if (m.roomId !== roomId || typeof m.id !== 'string' || !UUID.test(m.id) ||
      typeof m.senderId !== 'string' || !m.senderId.startsWith(roomId + ':') || m.senderId.length > 150 ||
      typeof m.username !== 'string' || !m.username || Array.from(m.username).length > 24 ||
      !Number.isSafeInteger(m.createdAt) || m.createdAt! <= 0 || m.createdAt! > 8.64e15) return;
  if (m.type === 'image') {
    const image = parseAttachment(m.image, m.id);
    if (!image || m.content !== '') return;
    return { roomId, id: m.id, senderId: m.senderId, username: m.username, content: '', createdAt: m.createdAt!, type: 'image', image };
  }
  if (m.type === 'rich') {
    const segments = parseRichSegments(m.segments, m.id);
    if (!segments) return;
    return { roomId, id: m.id, senderId: m.senderId, username: m.username,
      content: segmentText(segments), createdAt: m.createdAt!, type: 'rich', segments };
  }
  if (m.type !== 'text' || typeof m.content !== 'string' || !m.content.trim() || m.content.length > chatLimits.text) return;
  return { roomId, id: m.id, senderId: m.senderId, username: m.username, content: m.content,
    createdAt: m.createdAt!, type: m.type };
}

interface ChatPeer {
  channel: RTCDataChannel;
  queue: string[];
  queuedBytes: number;
  offers: Map<string, 'history' | 'live'>;
  historyBudget: number;
  historyBytesOffered: number;
  historyWait?: number;
  bandwidth?: { kbps: number; at: number };
  probe?: { token: string; at: number; kbps?: number };
  incomingProbe?: { token: string; at: number; next: number };
  history?: { messages: HistoryEntry[]; bytes: number; timer: number };
}

export class RoomChat {
  private messages = new Map<string, ChatMessage>();
  private seenIds = new Set<string>();
  private peers = new Map<string, ChatPeer>();
  private typingPeers = new Map<string, number>();
  private typingTimer?: number;
  private lastTypingSent?: number;
  private cached: ChatMessage[] = [];
  private images = new Map<string, Blob>();
  private imageOwners = new Map<string, string>();
  private liveReceipts = new Map<string, { peerId: string; remaining: Set<string>; failed: boolean }>();
  private imageBytes = 0;
  private downloads = new Map<string, Download>();
  private deliveries = new Map<string, Map<string, Delivery>>();
  private historyReceived = 0;
  private closed = false;
  private files = new RoomFiles({
    changed: () => this.startDownloads(),
    progress: (_, id, progress) => this.setImageTransfer(id, { state: 'receiving', progress }),
    received: (peer, id, blob, issue) => this.receivedImage(peer, id, blob, issue),
  });
  shareHistory = true;
  historyBudgetMB = -1;
  historyMessageLimit = HISTORY_LIMIT;
  localBandwidth?: number;
  peerBandwidth?: (id: string) => number | undefined;

  get meshBandwidth() {
    const values = [...this.peers.values()].map(peer => peer.bandwidth)
      .filter(value => value && Date.now() - value.at < 30_000).map(value => value!.kbps);
    if (this.localBandwidth !== undefined) values.push(this.localBandwidth);
    return values.length ? Math.min(...values) : undefined;
  }

  publishBandwidth() {
    for (const peer of this.peers.values()) this.enqueue(peer, { type: 'chat.bandwidth', kbps: this.localBandwidth ?? null });
  }
  probeLink(id: string) {
    const peer = this.peers.get(id);
    if (!peer || !this.ready(id) || peer.channel.bufferedAmount > 16_384 || (peer.probe && Date.now() - peer.probe.at < 20_000)) return;
    const token = crypto.randomUUID();
    peer.probe = { token, at: Date.now(), kbps: peer.probe?.kbps };
    for (let index = 0; index < 4; index++) {
      if (!this.enqueue(peer, { type: 'chat.probe', token, index, payload: '0'.repeat(8192) })) break;
    }
  }
  measuredLink(id: string) {
    const probe = this.peers.get(id)?.probe;
    return probe && Date.now() - probe.at < 45_000 ? probe.kbps : undefined;
  }

  private historyBudget(id?: string) {
    if (this.historyBudgetMB >= 0) return this.historyBudgetMB * 1_000_000;
    const link = id ? this.peerBandwidth?.(id) : undefined;
    const room = this.meshBandwidth;
    const measured = link === undefined ? room : Math.min(link, room ?? link);
    return measured === undefined ? imageLimits.send : Math.round(Math.max(0.25, Math.min(128, measured * 0.003)) * 1_000_000);
  }

  constructor(private roomId: string, private selfId: string, private changed: () => void,
    private report: (message: string) => void, private incoming?: (message: ChatMessage) => void) {}

  get list() { return this.cached; }
  get typingUsers() { return [...this.typingPeers.keys()]; }
  get syncing() { return [...this.peers.values()].some(p => p.history !== undefined); }
  ready(id: string) { return this.peers.get(id)?.channel.readyState === 'open'; }
  imageBlob(id: string) { return this.images.get(id); }
  bindFiles(id: string, channel: RTCDataChannel, maxSize: () => number | undefined) { this.files.bind(id, channel, maxSize); }

  private update() {
    this.cached = [...this.messages.values()].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    // Bound memory even for rooms that stay open for days.
    for (const m of this.cached.slice(0, -1000)) {
      this.messages.delete(m.id);
      this.liveReceipts.delete(m.id);
      for (const image of attachments(m)) {
        this.imageOwners.delete(image.id);
        this.dropImage(image.id);
        this.dropDownload(image.id);
        this.clearDeliveries(image.id);
        for (const peer of this.peers.values()) peer.offers.delete(image.id);
      }
    }
    this.cached = this.cached.slice(-1000);
    this.changed();
  }
  private add(m: WireMessage) {
    const images = attachments(m);
    if (this.seenIds.has(m.id) || images.some(image => this.imageOwners.has(image.id))) return;
    this.seenIds.add(m.id);
    if (this.seenIds.size > 6000) this.seenIds.delete(this.seenIds.values().next().value!);
    const message: ChatMessage = { ...m, receivedBy: [] };
    for (const image of images) this.imageOwners.set(image.id, m.id);
    if (m.image) message.imageTransfer = { state: 'unavailable' };
    if (m.type === 'rich') message.attachmentTransfers = Object.fromEntries(images.map(image => [image.id, { state: 'unavailable' }]));
    this.messages.set(m.id, message);
    return message;
  }
  send(content: string, username: string) {
    content = content.trim();
    if (!content || content.length > chatLimits.text) throw new Error('消息长度应为 1 至 2000 个字符。');
    this.setTyping(false);
    const message: WireMessage = { id: crypto.randomUUID(), roomId: this.roomId, senderId: this.selfId,
      username, content, createdAt: Date.now(), type: 'text' };
    this.add(message);
    for (const peer of this.peers.values()) this.enqueue(peer, { type: 'chat.message', message });
    this.update();
  }

  async sendImage({ blob, ...metadata }: PreparedImage, username: string, signal?: AbortSignal) {
    if (metadata.size > mediaLimit(metadata.mimeType) || Math.max(metadata.width, metadata.height) > originalImageLimits.side ||
      metadata.size !== blob.size) throw new Error('附件超过大小限制。');
    const id = crypto.randomUUID();
    const image = parseAttachment({ ...metadata, id, digest: await imageDigest(blob) }, id);
    signal?.throwIfAborted();
    if (this.closed || !image) throw new Error('图片发送失败。');
    const message: WireMessage = { id, roomId: this.roomId, senderId: this.selfId, username, createdAt: Date.now(), type: 'image', content: '', image };
    this.sendWithImages(message, new Map([[id, blob]]));
  }

  async sendRich(parts: readonly ComposerSegment[], username: string, signal?: AbortSignal) {
    if (!validSegments(parts)) throw new Error('每条消息最多 2000 个字符、4 个附件，附件合计最多 1024 MB。');
    if (!parts.some(part => part.type === 'image')) { this.send(segmentText(parts), username); return; }
    const id = crypto.randomUUID();
    const blobs = new Map<string, Blob>();
    const segments: ChatSegment[] = [];
    for (const part of parts) {
      if (part.type === 'text') {
        if (part.text) segments.push(part);
        continue;
      }
      const { blob, ...metadata } = part.image;
      const attachmentId = crypto.randomUUID();
      const image = parseAttachment({ ...metadata, id: attachmentId, digest: await imageDigest(blob) }, attachmentId);
      signal?.throwIfAborted();
      if (!image || !await validateReceivedImage(blob, image, false)) throw new Error('图片校验失败或文件已从缓存移除。');
      blobs.set(attachmentId, blob);
      segments.push({ type: 'image', presentation: part.presentation, image });
    }
    signal?.throwIfAborted();
    if (this.closed) throw new Error('消息发送失败。');
    const message: WireMessage = { id, roomId: this.roomId, senderId: this.selfId, username,
      createdAt: Date.now(), type: 'rich', content: segmentText(segments), segments };
    this.sendWithImages(message, blobs);
  }

  private sendWithImages(message: WireMessage, blobs: Map<string, Blob>) {
    // Rich content is reconstructed from its segments, keeping control frames under SCTP's 16 KiB limit.
    const wire = toWire(message);
    if (wireSize(JSON.stringify({ type: 'chat.message', roomId: this.roomId, message: wire })) > MAX_FRAME) {
      throw new Error('消息太长，请缩短文字或图片名称。');
    }
    this.setTyping(false);
    this.add(message);
    for (const [id, blob] of blobs) {
      this.cacheImage(id, blob);
      this.deliveries.set(id, new Map());
    }
    for (const [peerId, peer] of this.peers) {
      if (!this.ready(peerId)) continue;
      const sent = this.enqueue(peer, { type: 'chat.message', message: wire });
      for (const id of blobs.keys()) {
        if (sent) this.offer(peer, id, 'live');
        this.deliveries.get(id)!.set(peerId, { progress: 0, requested: false, issue: sent ? undefined : 'busy',
          timer: sent ? setTimeout(() => this.markDelivery(peerId, id, 0, 'timeout'), transferDuration(blobs.get(id)!.size)) : undefined });
      }
    }
    for (const id of blobs.keys()) this.updateDelivery(id);
  }

  private offer(peer: ChatPeer, id: string, purpose: 'live' | 'history') {
    if (peer.offers.get(id) === 'live') return;
    if (peer.offers.size >= MAX_OFFERS && !peer.offers.has(id)) peer.offers.delete(peer.offers.keys().next().value!);
    peer.offers.set(id, purpose);
  }

  private dropImage(id: string) {
    const blob = this.images.get(id);
    if (!blob) return;
    this.imageBytes -= blob.size;
    this.images.delete(id);
    releaseReceivedFile(blob);
  }

  private cacheImage(id: string, blob: Blob) {
    const message = this.messages.get(this.imageOwners.get(id) ?? '');
    const budget = blob.size > MAX_IMAGE_CACHE || (message && attachments(message).reduce((bytes, image) => bytes + image.size, 0) > MAX_IMAGE_CACHE) || [...this.images.values()].some(value => value.size > MAX_IMAGE_CACHE)
      ? chatLimits.attachmentBytes : Math.max(MAX_IMAGE_CACHE, this.historyBudget());
    while (this.imageBytes + blob.size > budget && this.images.size) {
      const oldest = this.images.keys().next().value!;
      this.dropImage(oldest);
      this.setImageTransfer(oldest, { state: 'unavailable' }, false);
    }
    this.images.set(id, blob);
    this.imageBytes += blob.size;
  }

  private setImageTransfer(id: string, imageTransfer: ChatMessage['imageTransfer'], publish = true) {
    const message = this.messages.get(this.imageOwners.get(id) ?? '');
    if (this.closed || !message) return;
    if (message.type === 'rich') {
      const attachmentTransfers = { ...message.attachmentTransfers };
      if (imageTransfer) attachmentTransfers[id] = imageTransfer;
      else delete attachmentTransfers[id];
      this.messages.set(message.id, { ...message, attachmentTransfers });
    } else this.messages.set(message.id, { ...message, imageTransfer });
    if (publish) this.update();
  }

  private requestImage(peer: ChatPeer, peerId: string, message: WireMessage, image: ImageAttachment, live: boolean) {
    const saved = this.messages.get(message.id);
    const known = saved && attachments(saved).find(item => item.id === image.id);
    if (this.closed || this.peers.get(peerId) !== peer || !known || known.digest !== image.digest || this.images.has(image.id)) return;
    let download = this.downloads.get(image.id);
    if (!download) {
      download = { image: known, sources: new Set(), liveSource: live ? peerId : undefined, timer: setTimeout(() => {
        this.dropDownload(image.id);
        if (!this.images.has(image.id)) this.failImage(image.id, download?.liveSource, 'timeout');
        this.startDownloads();
      }, transferDuration(image.size)) };
      this.downloads.set(image.id, download);
      this.setImageTransfer(image.id, { state: 'receiving', progress: 0 });
    }
    if (live) download.liveSource = peerId;
    download.sources.add(peerId);
    this.startDownloads();
  }

  private startDownloads() {
    if (this.closed) return;
    for (const [id, download] of this.downloads) {
      if (download.current) continue;
      for (const peerId of download.sources) {
        const historical = peerId !== download.liveSource;
        if (historical && this.historyReceived + download.image.size > this.historyBudget()) {
          download.sources.delete(peerId);
          continue;
        }
        const peer = this.peers.get(peerId);
        if (!peer || !this.ready(peerId) || !this.files.expect(peerId, download.image)) continue;
        download.current = peerId;
        download.sources.delete(peerId);
        if (this.enqueue(peer, { type: 'chat.file.request', messageId: id })) {
          if (historical) this.historyReceived += download.image.size;
        } else this.files.receiveFailed(peerId, id, 'busy');
        break;
      }
      if (!download.current && !download.sources.size && this.downloads.get(id) === download) {
        this.dropDownload(id);
        this.failImage(id, download.liveSource, 'busy');
      }
    }
  }

  private dropDownload(id: string) {
    const download = this.downloads.get(id);
    if (!download) return;
    clearTimeout(download.timer);
    this.downloads.delete(id);
    if (download.current) this.files.receiveFailed(download.current, id, 'closed');
  }

  private receivedImage(peerId: string, id: string, blob?: Blob, issue?: ImageTransferIssue) {
    const download = this.downloads.get(id);
    if (this.closed || !download || download.current !== peerId) { if (blob) releaseReceivedFile(blob); return; }
    download.current = undefined;
    const peer = this.peers.get(peerId);
    if (blob) {
      this.dropDownload(id);
      this.cacheImage(id, blob);
      this.setImageTransfer(id, undefined);
      this.settleReceipt(id, false);
    } else {
      if (download.liveSource === peerId && peer) this.enqueue(peer, { type: 'chat.file.reject', messageId: id, issue });
      if (!download.sources.size) {
        this.dropDownload(id);
        this.failImage(id, download.liveSource, issue);
      }
    }
    this.startDownloads();
  }

  private failImage(id: string, liveSource?: string, issue?: ImageTransferIssue) {
    this.setImageTransfer(id, { state: liveSource ? 'failed' : 'unavailable', issue });
    this.settleReceipt(id, true);
  }

  private settleReceipt(attachmentId: string, failed: boolean) {
    const messageId = this.imageOwners.get(attachmentId);
    if (!messageId) return;
    const receipt = this.liveReceipts.get(messageId);
    if (!receipt?.remaining.delete(attachmentId)) return;
    receipt.failed ||= failed;
    if (receipt.remaining.size) return;
    this.liveReceipts.delete(messageId);
    const peer = this.peers.get(receipt.peerId);
    if (!receipt.failed && peer) this.enqueue(peer, { type: 'chat.ack', messageId });
    const message = this.messages.get(messageId);
    if (message && (!receipt.failed || message.content.trim())) this.incoming?.(message);
  }

  private clearDeliveries(id: string) {
    for (const delivery of this.deliveries.get(id)?.values() ?? []) clearTimeout(delivery.timer);
    this.deliveries.delete(id);
  }

  private updateDelivery(id: string) {
    const parts = [...(this.deliveries.get(id)?.values() ?? [])];
    const pending = parts.some(item => !item.complete && !item.issue);
    const failed = parts.find(item => item.issue);
    this.setImageTransfer(id, !this.images.has(id) ? { state: 'unavailable' }
      : pending ? { state: 'sending', progress: parts.reduce((sum, part) => sum + part.progress, 0) / parts.length }
      : failed ? { state: 'failed', issue: failed.issue } : undefined);
    if (!pending) this.clearDeliveries(id);
  }

  private markDelivery(peerId: string, id: string, progress: number, issue?: ImageTransferIssue) {
    const delivery = this.deliveries.get(id)?.get(peerId);
    if (!delivery || delivery.complete || delivery.issue || this.closed) return;
    delivery.progress = progress;
    delivery.issue = issue;
    if (issue) clearTimeout(delivery.timer);
    this.updateDelivery(id);
  }
  setTyping(active: boolean) {
    window.clearTimeout(this.typingTimer);
    if (!active) {
      if (this.lastTypingSent === undefined) return;
      this.lastTypingSent = undefined;
    } else {
      this.typingTimer = window.setTimeout(() => this.setTyping(false), TYPING_IDLE_MS);
      const now = Date.now();
      if (this.lastTypingSent !== undefined && now - this.lastTypingSent < TYPING_REFRESH_MS) return;
      this.lastTypingSent = now;
    }
    for (const peer of this.peers.values()) this.sendTyping(peer, active);
  }

  private sendTyping({ channel }: ChatPeer, isTyping: boolean) {
    if (channel.readyState !== 'open' || channel.bufferedAmount >= 48 * 1024) return;
    // Drop transient updates on congested channels. Receivers expire them automatically.
    try { channel.send(JSON.stringify({ type: 'chat.typing', roomId: this.roomId, isTyping })); }
    catch { /* The channel may have just closed. */ }
  }

  clearTyping(id: string) {
    const timer = this.typingPeers.get(id);
    if (timer === undefined) return;
    window.clearTimeout(timer);
    this.typingPeers.delete(id);
    this.changed();
  }

  private receiveTyping(id: string, isTyping: boolean) {
    if (!isTyping) { this.clearTyping(id); return; }
    const timer = this.typingPeers.get(id);
    window.clearTimeout(timer);
    this.typingPeers.set(id, window.setTimeout(() => this.clearTyping(id), TYPING_EXPIRY_MS));
    if (timer === undefined) this.changed();
  }
  private enqueue(peer: ChatPeer, body: object) {
    if (peer.channel.readyState !== 'open') return false;
    const frame = JSON.stringify({ roomId: this.roomId, ...body });
    const size = wireSize(frame);
    if (size > MAX_FRAME) return false;
    if (peer.queuedBytes + size > 512 * 1024) {
      this.report('一名成员的聊天连接繁忙，部分消息尚未送达。');
      return false;
    }
    peer.queue.push(frame);
    peer.queuedBytes += size;
    this.flush(peer);
    return true;
  }
  private flush(peer: ChatPeer) {
    while (peer.channel.readyState === 'open' && peer.queue.length && peer.channel.bufferedAmount < 48 * 1024) {
      const frame = peer.queue[0];
      try { peer.channel.send(frame); } catch { return; }
      peer.queue.shift();
      peer.queuedBytes -= wireSize(frame);
    }
  }
  private finish(id: string, peer: ChatPeer) {
    if (!peer.history) return;
    window.clearTimeout(peer.history.timer);
    const entries = peer.history.messages;
    peer.history = undefined;
    for (const { message } of entries) this.add(message);
    for (const { message, offered } of entries) {
      for (const image of offered) this.requestImage(peer, id, message, image, false);
    }
    this.update();
  }
  private sendHistory(peer: ChatPeer, limit: number, before?: number) {
    const available = this.shareHistory
      ? this.cached.filter(m => before === undefined || m.createdAt < before).slice(-limit) : [];
    let bytes = 0;
    // One message per frame works even with browsers limited to 16 KiB SCTP messages.
    for (let i = available.length - 1; i >= 0; i--) {
      const m = available[i];
      const message = parseMessage(m, this.roomId);
      if (!message) continue;
      let budget = peer.historyBudget;
      const offered = attachments(message).filter(image => {
        if (image.size > budget || !this.images.has(image.id)) return false;
        budget -= image.size;
        return true;
      });
      const frame = { type: 'chat.history.batch', senderId: this.selfId, messages: [toWire(message)], hasMore: true,
        ...(offered.length && (message.type === 'image' ? { imageAvailable: message.id }
          : { attachmentsAvailable: offered.map(image => image.id) })) };
      const size = wireSize(JSON.stringify({ roomId: this.roomId, ...frame }));
      if (bytes + size > HISTORY_BYTES - 512) break;
      bytes += size;
      if (this.enqueue(peer, frame)) {
        peer.historyBytesOffered += peer.historyBudget - budget;
        peer.historyBudget = budget;
        for (const image of offered) this.offer(peer, image.id, 'history');
      }
    }
    this.enqueue(peer, { type: 'chat.history.batch', senderId: this.selfId, messages: [], hasMore: false });
  }
  private receive(id: string, peer: ChatPeer, data: unknown) {
    if (typeof data !== 'string' || data.length > MAX_FRAME || wireSize(data) > MAX_FRAME) return;
    let frame;
    try { frame = JSON.parse(data); } catch { return; }
    if (!frame || frame.roomId !== this.roomId) return;
    switch (frame.type) {
      case 'chat.probe': {
        if (!UUID.test(typeof frame.token === 'string' ? frame.token : '') || typeof frame.payload !== 'string' || frame.payload.length !== 8192) return;
        const now = performance.now();
        if (frame.index === 0) { peer.incomingProbe = { token: frame.token, at: now, next: 1 }; break; }
        const probe = peer.incomingProbe;
        if (!probe || frame.token !== probe.token || frame.index !== probe.next) return;
        if (++probe.next === 4) {
          peer.incomingProbe = undefined;
          this.enqueue(peer, { type: 'chat.probe.result', token: probe.token, ms: Math.max(1, now - probe.at) });
        }
        break;
      }
      case 'chat.probe.result': {
        const probe = peer.probe;
        if (!probe || probe.token !== frame.token || Date.now() - probe.at > 5000 ||
          typeof frame.ms !== 'number' || !Number.isFinite(frame.ms) || frame.ms < 1 || frame.ms > 5000) return;
        probe.kbps = Math.round(3 * 8192 * 8 / frame.ms);
        break;
      }
      case 'chat.bandwidth': {
        const value = frame.kbps;
        if (value === null) peer.bandwidth = undefined;
        else if (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 100_000_000) peer.bandwidth = { kbps: value, at: Date.now() };
        else return;
        this.changed();
        break;
      }
      case 'chat.message': {
        const m = parseMessage(frame.message, this.roomId);
        if (!m || m.senderId !== id) return;
        const added = this.add(m);
        const images = attachments(m);
        if (images.length) {
          if (added) {
            this.liveReceipts.set(m.id, { peerId: id, remaining: new Set(images.map(image => image.id)), failed: false });
            this.update();
            for (const image of images) this.requestImage(peer, id, m, image, true);
          } else {
            const known = this.messages.get(m.id);
            if (known && known.senderId === id && JSON.stringify(toWire(known)) === JSON.stringify(toWire(m))
              && images.every(image => this.images.has(image.id))) this.enqueue(peer, { type: 'chat.ack', messageId: m.id });
          }
          break;
        }
        this.enqueue(peer, { type: 'chat.ack', messageId: m.id });
        if (added) {
          this.update();
          if (id !== this.selfId) this.incoming?.(added);
        }
        break;
      }
      case 'chat.typing':
        if (typeof frame.isTyping === 'boolean') this.receiveTyping(id, frame.isTyping);
        break;
      case 'chat.ack': {
        const m = this.messages.get(frame.messageId);
        if (!m || m.senderId !== this.selfId || m.receivedBy.includes(id)) return;
        const deliveries = attachments(m).map(image => ({ id: image.id, delivery: this.deliveries.get(image.id)?.get(id) }));
        if (deliveries.some(({ delivery }) => !delivery?.requested || delivery.issue || delivery.progress !== 1)) return;
        this.messages.set(m.id, { ...m, receivedBy: [...m.receivedBy, id] });
        for (const { id, delivery } of deliveries) {
          if (!delivery) continue;
          delivery.complete = true;
          clearTimeout(delivery.timer);
          this.updateDelivery(id);
        }
        if (!deliveries.length) this.update();
        break;
      }
      case 'chat.file.request': {
        const attachmentId = frame.messageId;
        const m = this.messages.get(this.imageOwners.get(attachmentId) ?? '');
        const image = m && attachments(m).find(image => image.id === attachmentId);
        const purpose = peer.offers.get(attachmentId);
        if (!image || !purpose) return;
        peer.offers.delete(attachmentId);
        const delivery = this.deliveries.get(attachmentId)?.get(id);
        if (delivery && purpose === 'live') delivery.requested = true;
        const failed = (issue: ImageTransferIssue) => this.enqueue(peer, { type: 'chat.file.failed', messageId: attachmentId, issue });
        if (purpose === 'history' && !this.shareHistory) { failed('closed'); return; }
        this.files.send(id, image, () => purpose !== 'history' || this.shareHistory ? this.images.get(attachmentId) : undefined, (progress, issue) => {
          if (purpose === 'live') this.markDelivery(id, attachmentId, progress, issue);
          if (issue && this.peers.get(id) === peer) failed(issue);
        });
        break;
      }
      case 'chat.file.failed':
        if (typeof frame.messageId === 'string' && isTransferIssue(frame.issue)) this.files.receiveFailed(id, frame.messageId, frame.issue);
        break;
      case 'chat.file.reject':
        if (typeof frame.messageId === 'string' && isTransferIssue(frame.issue)) this.markDelivery(id, frame.messageId, 0, frame.issue);
        break;
      case 'chat.history.request': {
        if (frame.requesterId !== id || !Number.isInteger(frame.limit) || frame.limit < 1) return;
        const before = Number.isSafeInteger(frame.before) ? frame.before : undefined;
        const limit = Math.min(frame.limit, this.historyMessageLimit);
        if (!limit) {
          this.enqueue(peer, { type: 'chat.history.batch', senderId: this.selfId, messages: [], hasMore: false });
          break;
        }
        if (before === undefined && this.peerBandwidth && this.historyBudgetMB === -1 && this.peerBandwidth(id) === undefined) {
          if (peer.historyWait !== undefined) return;
          this.probeLink(id);
          peer.historyWait = window.setTimeout(() => {
            peer.historyWait = undefined;
            if (this.peers.get(id) !== peer) return;
            peer.historyBudget = Math.max(0, this.historyBudget(id) - peer.historyBytesOffered);
            this.sendHistory(peer, limit, before);
          }, 1200);
        } else {
          if (before === undefined) peer.historyBudget = Math.max(0, this.historyBudget(id) - peer.historyBytesOffered);
          this.sendHistory(peer, limit, before);
        }
        break;
      }
      case 'chat.history.batch': {
        const history = peer.history;
        if (!history || frame.senderId !== id || !Array.isArray(frame.messages)) return;
        history.bytes += wireSize(data);
        if (history.bytes > HISTORY_BYTES || frame.messages.length > HISTORY_LIMIT - history.messages.length) {
          this.finish(id, peer);
          return;
        }
        for (const value of frame.messages) {
          const message = parseMessage(value, this.roomId);
          if (!message) continue;
          const offered = attachments(message).filter(image => message.type === 'image'
            ? frame.imageAvailable === image.id
            : Array.isArray(frame.attachmentsAvailable) && frame.attachmentsAvailable.length <= chatLimits.attachments
              && frame.attachmentsAvailable.includes(image.id));
          history.messages.push({ message, offered });
        }
        if (frame.hasMore === false) this.finish(id, peer);
      }
    }
  }
  bind(id: string, channel: RTCDataChannel) {
    if (channel.label !== 'meshchat-chat' || this.peers.has(id)) { channel.close(); return; }
    const peer: ChatPeer = { channel, queue: [], queuedBytes: 0, offers: new Map(), historyBudget: this.historyBudget(id), historyBytesOffered: 0 };
    this.peers.set(id, peer);
    channel.bufferedAmountLowThreshold = 16 * 1024;
    channel.onbufferedamountlow = () => this.flush(peer);
    channel.onmessage = e => this.receive(id, peer, e.data);
    channel.onclose = () => this.remove(id);
    const opened = () => {
      peer.history = { messages: [], bytes: 0, timer: window.setTimeout(() => this.finish(id, peer), 8000) };
      this.enqueue(peer, { type: 'chat.history.request', requesterId: this.selfId, limit: HISTORY_LIMIT });
      if (this.lastTypingSent !== undefined) this.sendTyping(peer, true);
      this.startDownloads();
      this.changed();
    };
    channel.onopen = opened;
    if (channel.readyState === 'open') opened();
  }
  remove(id: string) {
    const peer = this.peers.get(id);
    this.peers.delete(id);
    this.files.remove(id);
    if (!peer) return;
    for (const [messageId, download] of this.downloads) {
      if (download.sources.delete(id) && !download.current && !download.sources.size) {
        this.dropDownload(messageId);
        this.failImage(messageId, download.liveSource, 'closed');
      }
    }
    for (const messageId of this.deliveries.keys()) this.markDelivery(id, messageId, 0, 'closed');
    this.clearTyping(id);
    clearTimeout(peer.historyWait);
    this.finish(id, peer);
    peer.channel.onopen = peer.channel.onmessage = peer.channel.onclose = peer.channel.onbufferedamountlow = null;
    peer.channel.close();
    this.changed();
  }
  close() {
    this.closed = true;
    this.setTyping(false);
    for (const id of this.peers.keys()) this.remove(id);
    this.files.close();
    for (const id of this.downloads.keys()) this.dropDownload(id);
    for (const id of this.deliveries.keys()) this.clearDeliveries(id);
    for (const id of this.images.keys()) this.dropImage(id);
    this.imageOwners.clear();
    this.liveReceipts.clear();
    this.imageBytes = 0;
    this.messages.clear();
    this.seenIds.clear();
    this.cached = [];
  }
}
