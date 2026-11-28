import { DurableObject } from 'cloudflare:workers'
import { ApiError, SerialQueue, checkPassword, errorResponse, fail, hashMemberToken, hashPassword, jsonObject, label, newMemberToken, passwordInput, readMemberToken } from './security'
import type { PasswordHash } from './security'

const GRACE = 45000
const TICKET_LIFETIME = 30000
const MEMBER_LIFETIME = 8 * 60 * 60 * 1000
const INVALID_MEMBER = '房间成员凭证已失效，请重新加入。'

interface Grant {
  username: string
  muted: boolean
  expiresAt: number
  tokenHash: string
  hasConnected?: true
  ticket?: string
  ticketUntil?: number
  connection?: string
  offlineUntil: number
}

interface Room {
  id: string
  name: string
  owner: string
  locked: boolean
  maxParticipants: number
  password: PasswordHash | null
  emptyUntil?: number
  grants: Record<string, Grant>
}

interface Attachment { userId: string, connection: string }
type Data = Record<string, unknown>

async function readBody(request: Request) {
  try { return jsonObject(await request.json()) }
  catch { throw new ApiError(400, '请提交有效的 JSON 对象。') }
}

function signalPayload(message: Data) {
  if (message.description !== undefined) {
    const { type, sdp } = jsonObject(message.description)
    if ((type === 'offer' || type === 'answer') && typeof sdp === 'string' && sdp.startsWith('v=0') && sdp.length <= 60000) {
      return { description: { type, sdp } }
    }
  } else if (message.candidate !== undefined) {
    if (message.candidate === null) return { candidate: null }
    const { candidate, sdpMid, sdpMLineIndex, usernameFragment } = jsonObject(message.candidate)
    if (typeof candidate === 'string' && candidate.length <= 2048 && (!candidate || candidate.startsWith('candidate:')) &&
      (sdpMid == null || typeof sdpMid === 'string' && sdpMid.length < 128) &&
      (sdpMLineIndex == null || Number.isInteger(sdpMLineIndex)) &&
      (usernameFragment == null || typeof usernameFragment === 'string' && usernameFragment.length <= 256)) {
      return { candidate: { candidate, sdpMid, sdpMLineIndex, usernameFragment } }
    }
  } else if (message.relay === 'request' || message.relay === 'accept' || message.relay === 'decline') {
    return { relay: message.relay }
  }
  throw new ApiError(400, '无效的 WebRTC 信令。')
}

export class RoomDurableObject extends DurableObject<Env> {
  private state?: Room
  private queue = new SerialQueue()
  private rates = new WeakMap<WebSocket, { start: number, count: number }>()

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.blockConcurrencyWhile(async () => {
      this.state = await ctx.storage.get<Room>('room')
      if (!this.state) return
      // A runtime restart can close sockets before a close callback was delivered.
      let changed = false
      for (const [userId, grant] of Object.entries(this.state.grants)) {
        if (!grant.tokenHash) {
          // Previously issued grants cannot authenticate in the new model.
          this.disconnect(userId, 4001, 'Membership ended')
          changed = true
        } else if (grant.connection && !this.socket(userId)) {
          delete grant.connection
          grant.offlineUntil = Date.now() + GRACE
          changed = true
        }
      }
      await this.sweep(changed)
    })
  }

  private get room() {
    if (!this.state) throw new ApiError(404, '房间不存在或已结束。')
    return this.state
  }

  private members() {
    return Object.entries(this.room.grants).filter(([, grant]) => grant.connection)
  }

  private participant(userId: string, grant: Grant) {
    return { userId, participantId: `${this.room.id}:${userId}`, username: grant.username, muted: grant.muted, connectionId: grant.connection }
  }

  private info() {
    const { id, name, owner, locked, password, maxParticipants } = this.room
    return { id, name, ownerId: `${id}:${owner}`, locked, hasPassword: Boolean(password), maxParticipants, participantCount: this.members().length }
  }

  private socket(userId: string) {
    const id = this.room.grants[userId]?.connection
    if (!id) return undefined
    return this.ctx.getWebSockets(userId).find(ws => (ws.deserializeAttachment() as Attachment)?.connection === id && ws.readyState === WebSocket.OPEN)
  }

  private snapshots() {
    const members = this.members()
    const room = this.info()
    const participants = members.map(([id, grant]) => this.participant(id, grant))
    for (const [id] of members) {
      this.socket(id)?.send(JSON.stringify({ type: 'room.snapshot', room, participants, selfId: `${room.id}:${id}` }))
    }
  }

  private async save() {
    const room = this.room
    const members = this.members()
    if (members.length) {
      delete room.emptyUntil
      // Keep the creator's seat until their initial WebSocket ticket expires.
      const owner = room.grants[room.owner]
      if (!owner?.connection && (owner?.ticketUntil ?? 0) <= Date.now()) room.owner = members[0][0]
    } else {
      room.emptyUntil ??= Date.now() + GRACE
    }
    const deadlines = Object.values(room.grants).flatMap(grant =>
      [grant.expiresAt, grant.connection ? Infinity : grant.offlineUntil, grant.ticketUntil ?? Infinity])
    const next = Math.min(room.emptyUntil ?? Infinity, ...deadlines)
    await this.ctx.storage.put('room', room)
    if (await this.ctx.storage.getAlarm() !== next) await this.ctx.storage.setAlarm(next)
  }

  private disconnect(userId: string, code: number, reason: string) {
    this.socket(userId)?.close(code, reason)
    delete this.room.grants[userId]
  }

  private async destroy() {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== WebSocket.OPEN) continue
      try { ws.send(JSON.stringify({ type: 'room.closed' })) } catch { /* A peer can disconnect during room closure. */ }
      try { ws.close(4004, 'Room closed') } catch { /* Continue clearing the room if a peer has disconnected. */ }
    }
    this.state = undefined
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
  }

  private async sweep(forceSchedule = false) {
    if (!this.state) return
    const now = Date.now()
    if (this.room.emptyUntil && this.room.emptyUntil <= now) return this.destroy()
    let changed = false
    for (const [id, grant] of Object.entries(this.room.grants)) {
      if (grant.expiresAt <= now || !grant.connection && grant.offlineUntil <= now) {
        this.disconnect(id, 4001, 'Membership ended')
        changed = true
      } else if (grant.ticketUntil && grant.ticketUntil <= now) {
        delete grant.ticket
        delete grant.ticketUntil
        changed = true
      }
    }
    if (changed || forceSchedule) await this.save()
    if (changed) this.snapshots()
  }

  private async admit(data: Data, create: boolean) {
    const username = label(data.username, 24, '昵称')
    const password = passwordInput(data.password)
    const now = Date.now()
    const userId = crypto.randomUUID()
    const memberToken = newMemberToken()
    const grant: Grant = { username, muted: true, expiresAt: now + MEMBER_LIFETIME, tokenHash: await hashMemberToken(memberToken), offlineUntil: now + GRACE }
    if (create) {
      if (this.state) throw new ApiError(409, '房间已存在。')
      const name = label(data.name, 64, '房间名')
      const capacity = data.maxParticipants ?? 20
      if (typeof capacity !== 'number' || !Number.isInteger(capacity) || capacity < 1 || capacity > 20) throw new ApiError(400, '房间人数需在 1–20 之间。')
      this.state = { id: this.ctx.id.name!, owner: userId, locked: false, password: await hashPassword(password), name, maxParticipants: capacity, grants: {} }
    } else {
      const room = this.room
      if (room.locked) throw new ApiError(423, '房间已锁定。')
      if (room.password && (!password || !await checkPassword(password, room.password))) throw new ApiError(403, '房间密码不正确。')
    }
    const ticket = this.issueTicket(userId, grant)
    const room = this.room
    room.grants[userId] = grant
    // Keep at most one roomful of disconnected resume grants during heavy churn.
    const offline = Object.entries(room.grants).filter(([, g]) => !g.connection && !g.ticket).sort((a, b) => a[1].offlineUntil - b[1].offlineUntil)
    for (const [id] of offline.slice(0, Math.max(0, offline.length - room.maxParticipants))) delete room.grants[id]
    await this.save()
    return Response.json({ room: this.info(), self: this.participant(userId, grant), ticket, expiresAt: grant.expiresAt, memberToken }, { status: create ? 201 : 200 })
  }

  private issueTicket(userId: string, grant: Grant) {
    const now = Date.now()
    const occupied = Object.entries(this.room.grants).filter(([id, other]) => id !== userId && (other.connection || (other.ticketUntil ?? 0) > now))
    if (occupied.length >= this.room.maxParticipants) throw new ApiError(409, '房间人数已满。')
    grant.ticket = crypto.randomUUID()
    grant.ticketUntil = Math.min(now + TICKET_LIFETIME, grant.expiresAt, grant.connection ? Infinity : grant.offlineUntil)
    return grant.ticket
  }

  private async authenticate(request: Request) {
    const tokenHash = await hashMemberToken(readMemberToken(request))
    const member = Object.entries(this.room.grants).find(([, grant]) => grant.tokenHash === tokenHash)
    const now = Date.now()
    if (!member || member[1].expiresAt <= now || !member[1].connection && member[1].offlineUntil <= now) {
      throw new ApiError(401, INVALID_MEMBER)
    }
    return member
  }

  private async upgrade(request: Request) {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return fail(426, '需要 WebSocket 连接。')
    const protocols = request.headers.get('Sec-WebSocket-Protocol')?.split(',').map(s => s.trim())
    if (!protocols || protocols.length !== 2 || protocols[0] !== 'meshchat') return fail(403, '入房票据无效。')
    const admitted = Object.entries(this.room.grants).find(([, g]) => g.ticket === protocols[1] && (g.ticketUntil ?? 0) > Date.now())
    if (!admitted) return fail(403, '入房票据已失效，请重新加入。')
    const [userId, grant] = admitted
    this.socket(userId)?.close(4009, 'Connection replaced')
    const pair = new WebSocketPair()
    const connection = crypto.randomUUID()
    grant.connection = connection
    grant.hasConnected = true
    delete grant.ticket
    delete grant.ticketUntil
    this.ctx.acceptWebSocket(pair[1], [userId])
    pair[1].serializeAttachment({ userId, connection } satisfies Attachment)
    await this.save()
    this.snapshots()
    return new Response(null, { status: 101, webSocket: pair[0], headers: { 'Sec-WebSocket-Protocol': 'meshchat' } })
  }

  async fetch(request: Request) {
    return this.queue.run(async () => {
      try {
        await this.sweep()
        const action = new URL(request.url).pathname
        if (action === '/info') return Response.json({ room: this.info() })
        if (action === '/socket') return await this.upgrade(request)
        if (action === '/create' || action === '/join') return await this.admit(await readBody(request), action === '/create')
        const [userId, grant] = await this.authenticate(request)
        if (action === '/reconnect') {
          const ticket = this.issueTicket(userId, grant)
          await this.save()
          return Response.json({ room: this.info(), self: this.participant(userId, grant), ticket, expiresAt: grant.expiresAt })
        }
        if (action === '/leave') {
          this.disconnect(userId, 1000, 'Left room')
          await this.save()
          this.snapshots()
          return Response.json({ ok: true })
        }
        if (!grant.connection) throw new ApiError(403, '请先进入房间。')
        if (action === '/member') return Response.json({ ok: true })
        if (this.room.owner !== userId) throw new ApiError(403, '仅房主可管理房间。')
        if (action === '/close') {
          await this.destroy()
          return Response.json({ ok: true })
        }
        const data = await readBody(request)
        if (action === '/settings') await this.updateRoom(data)
        else if (action === '/kick') {
          const target = this.target(data.participantId)
          if (!this.room.grants[target] || target === userId) throw new ApiError(400, '无法移除此成员。')
          this.disconnect(target, 4003, 'Removed by owner')
        } else throw new ApiError(404, '接口不存在。')
        await this.save()
        this.snapshots()
        return Response.json({ ok: true })
      } catch (error) { return errorResponse(error) }
    })
  }

  private async updateRoom(data: Data) {
    if (data.locked !== undefined && typeof data.locked !== 'boolean') throw new ApiError(400, '锁定状态无效。')
    if (data.password !== undefined) this.room.password = await hashPassword(passwordInput(data.password))
    if (typeof data.locked === 'boolean') this.room.locked = data.locked
    if (data.password !== undefined || data.locked === true) {
      // Revoke pending new admissions that passed the old access rules.
      for (const [id, grant] of Object.entries(this.room.grants)) {
        if (!grant.hasConnected) delete this.room.grants[id]
      }
    }
  }

  private async handleMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const { userId, connection } = ws.deserializeAttachment() as Attachment
    const grant = this.state?.grants[userId]
    if (!grant || grant.connection !== connection) return
    if (grant.expiresAt <= Date.now()) return this.sweep()
    const window = this.rates.get(ws) ?? { start: Date.now(), count: 0 }
    if (Date.now() - window.start >= 10000) { window.count = 0; window.start = Date.now() }
    this.rates.set(ws, window)
    if (++window.count > 600) { ws.close(1008, 'Too many signals'); return }
    if (typeof message !== 'string' || message.length > 65536) { ws.close(1009, 'Invalid message size'); return }
    let data: Data
    try { data = jsonObject(JSON.parse(message)) } catch { throw new ApiError(400, '无效的信令格式。') }
    if (data.type === 'signal') {
      const to = this.target(data.to)
      if (to === userId) throw new ApiError(400, '请选择其他成员。')
      this.socket(to)?.send(JSON.stringify({ type: 'signal', from: `${this.room.id}:${userId}`, ...signalPayload(data) }))
      return
    }
    if (data.type !== 'participant.update') throw new ApiError(400, '不支持的信令类型。')
    const username = data.username === undefined ? grant.username : label(data.username, 24, '昵称')
    if (data.muted !== undefined && typeof data.muted !== 'boolean') throw new ApiError(400, '麦克风状态无效。')
    grant.username = username
    if (typeof data.muted === 'boolean') grant.muted = data.muted
    await this.save()
    this.snapshots()
  }

  private target(participantId: unknown) {
    if (typeof participantId !== 'string' || !participantId.startsWith(this.room.id + ':')) throw new ApiError(400, '成员不属于当前房间。')
    const id = participantId.slice(this.room.id.length + 1)
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new ApiError(400, '成员标识无效。')
    return id
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    await this.queue.run(async () => {
      try { await this.handleMessage(ws, message) } catch (error) {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'error', message: error instanceof ApiError ? error.message : '信令处理失败。' }))
      }
    })
  }

  async webSocketClose(ws: WebSocket, code: number) {
    await this.queue.run(async () => {
      const { userId, connection } = ws.deserializeAttachment() as Attachment
      if (code !== 1006 && ws.readyState !== WebSocket.CLOSED) ws.close()
      const grant = this.state?.grants[userId]
      if (grant?.connection !== connection) return
      delete grant.connection
      grant.offlineUntil = Date.now() + GRACE
      await this.save()
      this.snapshots()
    })
  }

  async webSocketError(ws: WebSocket) { await this.webSocketClose(ws, 1006) }
  async alarm() { await this.queue.run(() => this.sweep(true)) }
}
