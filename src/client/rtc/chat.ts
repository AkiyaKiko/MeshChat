import type { ChatMessage } from './types';

const encoder = new TextEncoder();
const MAX_FRAME = 16 * 1024;
const HISTORY_LIMIT = 100;
const HISTORY_BYTES = 256 * 1024;
const TYPING_IDLE_MS = 1800;
const TYPING_REFRESH_MS = 1200;
const TYPING_EXPIRY_MS = 3000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const wireSize = (value: string) => encoder.encode(value).byteLength;
type WireMessage = Omit<ChatMessage, 'receivedBy'>;

function parseMessage(input: unknown, roomId: string): WireMessage | undefined {
  if (!input || typeof input !== 'object') return;
  const m = input as Partial<WireMessage>;
  if (m.roomId !== roomId || typeof m.id !== 'string' || !UUID.test(m.id) ||
      typeof m.senderId !== 'string' || !m.senderId.startsWith(roomId + ':') || m.senderId.length > 150 ||
      typeof m.username !== 'string' || !m.username || Array.from(m.username).length > 24 ||
      typeof m.content !== 'string' || !m.content.trim() || m.content.length > 2000 ||
      !Number.isSafeInteger(m.createdAt) || m.createdAt! <= 0 || m.createdAt! > 8.64e15 || m.type !== 'text') return;
  return { roomId, id: m.id, senderId: m.senderId, username: m.username, content: m.content,
    createdAt: m.createdAt!, type: m.type };
}

interface ChatPeer {
  channel: RTCDataChannel;
  queue: string[];
  queuedBytes: number;
  history?: { messages: WireMessage[]; bytes: number; timer: number };
}

export class RoomChat {
  private messages = new Map<string, ChatMessage>();
  private seenIds = new Set<string>();
  private peers = new Map<string, ChatPeer>();
  private typingPeers = new Map<string, number>();
  private typingTimer?: number;
  private lastTypingSent?: number;
  private cached: ChatMessage[] = [];
  shareHistory = true;

  constructor(private roomId: string, private selfId: string, private changed: () => void,
    private report: (message: string) => void, private incoming?: (message: ChatMessage) => void) {}

  get list() { return this.cached; }
  get typingUsers() { return [...this.typingPeers.keys()]; }
  get syncing() { return [...this.peers.values()].some(p => p.history !== undefined); }
  ready(id: string) { return this.peers.get(id)?.channel.readyState === 'open'; }

  private update() {
    this.cached = [...this.messages.values()].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    // Bound memory even for rooms that stay open for days.
    for (const m of this.cached.slice(0, -1000)) this.messages.delete(m.id);
    this.cached = this.cached.slice(-1000);
    this.changed();
  }
  private add(m: WireMessage) {
    if (this.seenIds.has(m.id)) return;
    this.seenIds.add(m.id);
    const message: ChatMessage = { ...m, receivedBy: [] };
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
    if (peer.channel.readyState !== 'open') return;
    const frame = JSON.stringify({ roomId: this.roomId, ...body });
    const size = wireSize(frame);
    if (size > MAX_FRAME) return;
    if (peer.queuedBytes + size > 512 * 1024) {
      this.report('一名成员的聊天连接繁忙，部分消息尚未送达。');
      return;
    }
    peer.queue.push(frame);
    peer.queuedBytes += size;
    this.flush(peer);
  }
  private flush(peer: ChatPeer) {
    while (peer.channel.readyState === 'open' && peer.queue.length && peer.channel.bufferedAmount < 48 * 1024) {
      const frame = peer.queue[0];
      try { peer.channel.send(frame); } catch { return; }
      peer.queue.shift();
      peer.queuedBytes -= wireSize(frame);
    }
  }
  private finish(peer: ChatPeer) {
    if (!peer.history) return;
    window.clearTimeout(peer.history.timer);
    for (const m of peer.history.messages) this.add(m);
    peer.history = undefined;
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
      const frame = { type: 'chat.history.batch', senderId: this.selfId, messages: [message], hasMore: true };
      const size = wireSize(JSON.stringify({ roomId: this.roomId, ...frame }));
      if (bytes + size > HISTORY_BYTES - 512) break;
      bytes += size;
      this.enqueue(peer, frame);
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
        this.messages.set(m.id, { ...m, receivedBy: [...m.receivedBy, id] });
        this.update();
        break;
      }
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
          this.finish(peer);
          return;
        }
        for (const value of frame.messages) {
          const message = parseMessage(value, this.roomId);
          if (message) history.messages.push(message);
        }
        if (frame.hasMore === false) this.finish(peer);
      }
    }
  }
  bind(id: string, channel: RTCDataChannel) {
    if (channel.label !== 'meshchat-chat' || this.peers.has(id)) { channel.close(); return; }
    const peer: ChatPeer = { channel, queue: [], queuedBytes: 0 };
    this.peers.set(id, peer);
    channel.bufferedAmountLowThreshold = 16 * 1024;
    channel.onbufferedamountlow = () => this.flush(peer);
    channel.onmessage = e => this.receive(id, peer, e.data);
    channel.onclose = () => this.remove(id);
    const opened = () => {
      peer.history = { messages: [], bytes: 0, timer: window.setTimeout(() => this.finish(peer), 8000) };
      this.enqueue(peer, { type: 'chat.history.request', requesterId: this.selfId, limit: HISTORY_LIMIT });
      if (this.lastTypingSent !== undefined) this.sendTyping(peer, true);
      this.changed();
    };
    channel.onopen = opened;
    if (channel.readyState === 'open') opened();
  }
  remove(id: string) {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    this.clearTyping(id);
    this.finish(peer);
    peer.channel.onopen = peer.channel.onmessage = peer.channel.onclose = peer.channel.onbufferedamountlow = null;
    peer.channel.close();
    this.changed();
  }
  close() {
    this.setTyping(false);
    for (const id of this.peers.keys()) this.remove(id);
    this.messages.clear();
    this.seenIds.clear();
    this.cached = [];
  }
}
