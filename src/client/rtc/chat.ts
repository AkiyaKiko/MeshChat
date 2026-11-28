import type { ChatMessage, ImageAttachment, ImageTransferIssue } from './types';
import { RoomFiles, fileTransferLimits } from './fileTransfer';
import { imageDigest, imageLimits, messageIdPattern as UUID, needsCompression, parseAttachment, type PreparedImage } from './imageFiles';

const encoder = new TextEncoder();
const MAX_FRAME = 16 * 1024;
const HISTORY_LIMIT = 100;
const HISTORY_BYTES = 256 * 1024;
const TYPING_IDLE_MS = 1800;
const TYPING_REFRESH_MS = 1200;
const TYPING_EXPIRY_MS = 3000;
const MAX_IMAGE_CACHE = 12_000_000;
const wireSize = (value: string) => encoder.encode(value).byteLength;
type WireMessage = Omit<ChatMessage, 'receivedBy' | 'imageTransfer'>;
type HistoryEntry = { message: WireMessage; offered: boolean };
type Download = { image: ImageAttachment; liveSource?: string; sources: Set<string>; current?: string; timer: ReturnType<typeof setTimeout> };
type Delivery = { progress: number; requested: boolean; complete?: true; issue?: ImageTransferIssue; timer?: ReturnType<typeof setTimeout> };
const isTransferIssue = (value: unknown): value is ImageTransferIssue =>
  value === 'closed' || value === 'timeout' || value === 'invalid' || value === 'busy';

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
  if (m.type !== 'text' || typeof m.content !== 'string' || !m.content.trim() || m.content.length > 2000) return;
  return { roomId, id: m.id, senderId: m.senderId, username: m.username, content: m.content,
    createdAt: m.createdAt!, type: m.type };
}

interface ChatPeer {
  channel: RTCDataChannel;
  queue: string[];
  queuedBytes: number;
  offers: Map<string, 'history' | 'live'>;
  historyBudget: number;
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
  private imageBytes = 0;
  private downloads = new Map<string, Download>();
  private deliveries = new Map<string, Map<string, Delivery>>();
  private historyImageBudget: number = imageLimits.send;
  private closed = false;
  private files = new RoomFiles({
    changed: () => this.startDownloads(),
    progress: (_, id, progress) => this.setImageTransfer(id, { state: 'receiving', progress }),
    received: (peer, id, blob, issue) => this.receivedImage(peer, id, blob, issue),
  });
  shareHistory = true;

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
      this.dropImage(m.id);
      this.dropDownload(m.id);
      this.clearDeliveries(m.id);
      for (const peer of this.peers.values()) peer.offers.delete(m.id);
    }
    this.cached = this.cached.slice(-1000);
    this.changed();
  }
  private add(m: WireMessage) {
    if (this.seenIds.has(m.id)) return;
    this.seenIds.add(m.id);
    if (this.seenIds.size > 6000) this.seenIds.delete(this.seenIds.values().next().value!);
    const message: ChatMessage = { ...m, receivedBy: [],
      ...(m.type === 'image' ? { imageTransfer: { state: 'unavailable' as const } } : {}) };
    this.messages.set(m.id, message);
    return message;
  }
  send(content: string, username: string) {
    content = content.trim();
    if (!content || content.length > 2000) throw new Error('消息长度应为 1 至 2000 个字符。');
    this.setTyping(false);
    const message: WireMessage = { id: crypto.randomUUID(), roomId: this.roomId, senderId: this.selfId,
      username, content, createdAt: Date.now(), type: 'text' };
    this.add(message);
    for (const peer of this.peers.values()) this.enqueue(peer, { type: 'chat.message', message });
    this.update();
  }

  async sendImage({ blob, ...metadata }: PreparedImage, username: string, signal?: AbortSignal) {
    if (needsCompression({ blob, ...metadata }) || metadata.size !== blob.size) throw new Error('发送的图片不能超过 2 MB 或 2560 像素。');
    const id = crypto.randomUUID();
    const image = parseAttachment({ ...metadata, id, digest: await imageDigest(blob) }, id);
    signal?.throwIfAborted();
    if (this.closed || !image) throw new Error('图片发送失败。');
    this.setTyping(false);
    const message: WireMessage = { id, roomId: this.roomId, senderId: this.selfId, username, createdAt: Date.now(), type: 'image', content: '', image };
    this.add(message);
    this.cacheImage(id, blob);
    const deliveries = new Map<string, Delivery>();
    for (const [peerId, peer] of this.peers) {
      if (!this.files.ready(peerId) || !this.ready(peerId)) continue;
      const sent = this.enqueue(peer, { type: 'chat.message', message });
      if (sent) this.offer(peer, id, 'live');
      deliveries.set(peerId, { progress: 0, requested: false, issue: sent ? undefined : 'busy',
        timer: sent ? setTimeout(() => this.markDelivery(peerId, id, 0, 'timeout'), fileTransferLimits.duration) : undefined });
    }
    if (deliveries.size) {
      this.deliveries.set(id, deliveries);
      this.updateDelivery(id);
    } else this.setImageTransfer(id, undefined);
  }

  private offer(peer: ChatPeer, id: string, purpose: 'live' | 'history') {
    if (peer.offers.size >= 160) peer.offers.delete(peer.offers.keys().next().value!);
    peer.offers.set(id, purpose);
  }

  private dropImage(id: string) {
    const blob = this.images.get(id);
    if (!blob) return;
    this.imageBytes -= blob.size;
    this.images.delete(id);
  }

  private cacheImage(id: string, blob: Blob) {
    while (this.imageBytes + blob.size > MAX_IMAGE_CACHE && this.images.size) {
      const oldest = this.images.keys().next().value!;
      this.dropImage(oldest);
      const message = this.messages.get(oldest);
      if (message) this.messages.set(oldest, { ...message, imageTransfer: { state: 'unavailable' } });
    }
    this.images.set(id, blob);
    this.imageBytes += blob.size;
  }

  private setImageTransfer(id: string, imageTransfer: ChatMessage['imageTransfer']) {
    const message = this.messages.get(id);
    if (this.closed || !message) return;
    this.messages.set(id, { ...message, imageTransfer });
    this.update();
  }

  private requestImage(peer: ChatPeer, peerId: string, message: WireMessage, live: boolean) {
    const image = message.image;
    const known = this.messages.get(message.id)?.image;
    if (this.closed || this.peers.get(peerId) !== peer || !image || !known || known.digest !== image.digest || this.images.has(message.id)) return;
    let download = this.downloads.get(image.id);
    if (!download) {
      download = { image: known, sources: new Set(), liveSource: live ? peerId : undefined, timer: setTimeout(() => {
        this.dropDownload(image.id);
        if (!this.images.has(image.id)) this.setImageTransfer(image.id, { state: live ? 'failed' : 'unavailable', issue: 'timeout' });
        this.startDownloads();
      }, fileTransferLimits.duration) };
      this.downloads.set(image.id, download);
      this.setImageTransfer(image.id, { state: 'receiving', progress: 0 });
    }
    download.sources.add(peerId);
    this.startDownloads();
  }

  private startDownloads() {
    if (this.closed) return;
    for (const [id, download] of this.downloads) {
      if (download.current) continue;
      for (const peerId of download.sources) {
        const historical = peerId !== download.liveSource;
        if (historical && download.image.size > this.historyImageBudget) {
          download.sources.delete(peerId);
          continue;
        }
        const peer = this.peers.get(peerId);
        if (!peer || !this.ready(peerId) || !this.files.expect(peerId, download.image)) continue;
        download.current = peerId;
        download.sources.delete(peerId);
        if (this.enqueue(peer, { type: 'chat.file.request', messageId: id })) {
          if (historical) this.historyImageBudget -= download.image.size;
        } else this.files.receiveFailed(peerId, id, 'busy');
        break;
      }
      if (!download.current && !download.sources.size && this.downloads.get(id) === download) {
        this.dropDownload(id);
        this.setImageTransfer(id, { state: download.liveSource ? 'failed' : 'unavailable' });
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
    if (this.closed || !download || download.current !== peerId) return;
    download.current = undefined;
    const peer = this.peers.get(peerId);
    if (blob) {
      this.dropDownload(id);
      this.cacheImage(id, blob);
      if (download.liveSource === peerId && peer) this.enqueue(peer, { type: 'chat.ack', messageId: id });
      this.setImageTransfer(id, undefined);
      const message = this.messages.get(id);
      if (message && download.liveSource) this.incoming?.(message);
    } else {
      if (download.liveSource === peerId && peer) this.enqueue(peer, { type: 'chat.file.reject', messageId: id, issue });
      if (!download.sources.size) {
        this.dropDownload(id);
        this.setImageTransfer(id, { state: download.liveSource ? 'failed' : 'unavailable', issue });
      }
    }
    this.startDownloads();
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
      if (offered) this.requestImage(peer, id, message, false);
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
      const attachment = message.image;
      const offer = Boolean(attachment && attachment.size <= peer.historyBudget && this.images.has(message.id));
      const frame = { type: 'chat.history.batch', senderId: this.selfId, messages: [message], hasMore: true,
        ...(offer ? { imageAvailable: message.id } : {}) };
      const size = wireSize(JSON.stringify({ roomId: this.roomId, ...frame }));
      if (bytes + size > HISTORY_BYTES - 512) break;
      bytes += size;
      if (this.enqueue(peer, frame) && offer && attachment) {
        peer.historyBudget -= attachment.size;
        this.offer(peer, message.id, 'history');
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
      case 'chat.message': {
        const m = parseMessage(frame.message, this.roomId);
        if (!m || m.senderId !== id) return;
        const added = this.add(m);
        if (m.image) {
          if (added) { this.update(); this.requestImage(peer, id, m, true); }
          else if (this.images.has(m.id)) this.enqueue(peer, { type: 'chat.ack', messageId: m.id });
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
        const delivery = this.deliveries.get(m.id)?.get(id);
        if (m.image && (!delivery?.requested || delivery.issue)) return;
        this.messages.set(m.id, { ...m, receivedBy: [...m.receivedBy, id] });
        if (delivery) {
          delivery.complete = true;
          delivery.progress = 1;
          clearTimeout(delivery.timer);
          this.updateDelivery(m.id);
        } else this.update();
        break;
      }
      case 'chat.file.request': {
        const m = this.messages.get(frame.messageId);
        const purpose = peer.offers.get(frame.messageId);
        if (!m?.image || !purpose) return;
        peer.offers.delete(m.id);
        const delivery = this.deliveries.get(m.id)?.get(id);
        if (delivery && purpose === 'live') delivery.requested = true;
        const failed = (issue: ImageTransferIssue) => this.enqueue(peer, { type: 'chat.file.failed', messageId: m.id, issue });
        if (purpose === 'history' && !this.shareHistory) { failed('closed'); return; }
        this.files.send(id, m.image, () => purpose !== 'history' || this.shareHistory ? this.images.get(m.id) : undefined, (progress, issue) => {
          if (purpose === 'live') this.markDelivery(id, m.id, progress, issue);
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
        this.sendHistory(peer, Math.min(frame.limit, HISTORY_LIMIT), before);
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
          if (message) history.messages.push({ message, offered: Boolean(message.image && frame.imageAvailable === message.id) });
        }
        if (frame.hasMore === false) this.finish(id, peer);
      }
    }
  }
  bind(id: string, channel: RTCDataChannel) {
    if (channel.label !== 'meshchat-chat' || this.peers.has(id)) { channel.close(); return; }
    const peer: ChatPeer = { channel, queue: [], queuedBytes: 0, offers: new Map(), historyBudget: imageLimits.send };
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
        this.setImageTransfer(messageId, { state: download.liveSource ? 'failed' : 'unavailable', issue: 'closed' });
      }
    }
    for (const messageId of this.deliveries.keys()) this.markDelivery(id, messageId, 0, 'closed');
    this.clearTyping(id);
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
    this.images.clear();
    this.imageBytes = 0;
    this.messages.clear();
    this.seenIds.clear();
    this.cached = [];
  }
}
