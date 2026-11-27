import { QueryClient } from '@tanstack/react-query'
import { createStore, type StoreApi } from 'zustand/vanilla'
import { z } from 'zod'
import { MeshTransport } from '../rtc'
import { emptySnapshot, type MeshSettings, type MeshSnapshot } from '../rtc/types'
import { readSession, readSettings, saveSettings, saveSession } from './preferences'
import {
  admissionSchema, ApiError, parseRoomId, request, roomResponse, sessionSchema,
  socketMessage, turnResponse, type Admission, type Member, type RoomInfo, type Session,
} from './protocol'

export interface CreateRoomInput {
  name: string
  username: string
  password?: string
  maxMembers: number
}

export interface JoinRoomInput {
  roomId: string
  username: string
  password?: string
}

interface ClientState {
  busy: boolean
  error: string | null
  session: Pick<Session, 'userId' | 'expiresAt'> | null
  room: RoomInfo | null
  members: Member[]
  selfId: string | null
  status: 'idle' | 'connecting' | 'connected' | 'reconnecting'
  mesh: MeshTransport | null
  media: MeshSnapshot
  settings: MeshSettings
}

interface Connection {
  id: string
  resumeToken: string
  username: string
  socket?: WebSocket
  timer?: number
  attempt: number
  lastMuted?: boolean
}

const expiredMessage = '临时会话已过期，请重新登录。'
const disconnected = {
  room: null, members: [], selfId: null, status: 'idle' as const, mesh: null, media: emptySnapshot,
}

function publicSession(session: Session | null) {
  return session ? { userId: session.userId, expiresAt: session.expiresAt } : null
}

function messageOf(cause: unknown) {
  if (cause instanceof DOMException && cause.name === 'NotAllowedError') return '麦克风权限未开启，可以继续文字聊天。'
  if (cause instanceof DOMException && cause.name === 'NotFoundError') return '未找到可用的麦克风，可以继续文字聊天。'
  if (cause instanceof TypeError) return '连接失败，请检查网络后重试。'
  if (cause instanceof z.ZodError) return '服务返回了无法识别的数据，请刷新后重试。'
  return cause instanceof Error ? cause.message : '操作失败，请重试。'
}

function roomPath(id: string) {
  return '/api/rooms/' + encodeURIComponent(id)
}

function validId(value: string) {
  const id = parseRoomId(value)
  if (!id) throw new Error('请输入此站点的房间邀请链接或房间 ID。')
  return id
}

export class RoomClient {
  private session: Session | null
  readonly store: StoreApi<ClientState>
  private active?: Connection
  private requests = new AbortController()
  private expiryTimer?: number
  private query: QueryClient

  constructor(query: QueryClient) {
    this.query = query
    const saved = readSession()
    this.session = saved.session
    this.store = createStore<ClientState>(() => ({
      ...disconnected, busy: false, error: saved.expired ? expiredMessage : null,
      session: publicSession(saved.session), settings: readSettings(),
    }))
  }

  start() {
    this.requests = new AbortController()
    this.watchExpiry()
    window.addEventListener('popstate', this.onNavigation)
    window.addEventListener('pagehide', this.onPageHide)
    window.addEventListener('pageshow', this.watchExpiry)
    return () => {
      window.removeEventListener('popstate', this.onNavigation)
      window.removeEventListener('pagehide', this.onPageHide)
      window.removeEventListener('pageshow', this.watchExpiry)
      clearTimeout(this.expiryTimer)
      this.requests.abort()
      this.disconnect()
    }
  }

  private onNavigation = () => {
    if (this.active && parseRoomId(location.pathname) !== this.active.id) {
      void this.leave(false).catch(cause => this.report(cause))
    }
  }

  private onPageHide = () => {
    // Close local devices on bfcache entry too. The server observes the socket close.
    this.disconnect()
  }

  private watchExpiry = () => {
    clearTimeout(this.expiryTimer)
    if (!this.session) return
    const remaining = this.session.expiresAt - Date.now()
    if (remaining <= 0) this.expire()
    else this.expiryTimer = window.setTimeout(this.watchExpiry, Math.min(remaining, 2_147_000_000))
  }

  private installSession(value: Session | null) {
    this.session = value
    saveSession(value)
    this.store.setState({ session: publicSession(value) })
    this.watchExpiry()
  }

  private expire() {
    this.requests.abort()
    this.requests = new AbortController()
    this.disconnect()
    this.installSession(null)
    this.store.setState({ error: expiredMessage, busy: false })
  }

  private token() {
    if (!this.session) throw new Error('请先开始临时会话。')
    if (this.session.expiresAt <= Date.now()) {
      this.expire()
      throw new Error(expiredMessage)
    }
    return this.session.token
  }

  private async api(path: string, method = 'GET', body?: unknown) {
    const token = this.token()
    try {
      return await request(path, method, token, body, this.requests.signal)
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401 && this.session?.token === token) {
        this.expire()
        throw new Error(expiredMessage, { cause })
      }
      throw cause
    }
  }

  private report(cause: unknown) {
    if (!(cause instanceof DOMException && cause.name === 'AbortError')) {
      this.store.setState({ error: messageOf(cause) })
    }
  }

  clearError = () => this.store.setState({ error: null })

  private async perform<T>(action: () => Promise<T>): Promise<T> {
    if (this.store.getState().busy) throw new Error('正在处理上一项操作。')
    this.store.setState({ busy: true, error: null })
    try { return await action() }
    catch (cause) {
      this.report(cause)
      throw cause
    } finally {
      this.store.setState({ busy: false })
    }
  }

  login = () => this.perform(async () => {
    if (this.session && this.session.expiresAt > Date.now()) return
    const result = await request('/api/auth/session', 'POST', undefined, {}, this.requests.signal)
    this.installSession(sessionSchema.parse(result))
  })

  logout = () => this.perform(async () => {
    const token = this.session?.token
    const room = this.active
    this.disconnect()
    this.installSession(null)
    this.query.removeQueries({ queryKey: ['room'] })
    if (room) this.home()
    if (!token) return
    try {
      if (room) await request(roomPath(room.id) + '/leave', 'POST', token, {})
    } finally {
      await request('/api/auth/session', 'DELETE', token)
    }
  })

  lookupRoom = async (value: string): Promise<RoomInfo> => {
    try {
      const id = validId(value)
      return await this.query.fetchQuery({
        queryKey: ['room', id], staleTime: 0, gcTime: 60_000, retry: false,
        queryFn: async ({ signal }) => roomResponse.parse(await request(roomPath(id), 'GET', undefined, undefined, signal)).room,
      })
    } catch (cause) {
      this.report(cause)
      throw cause
    }
  }

  createRoom = (input: CreateRoomInput) => this.perform(async () => {
    if (this.active) throw new Error('请先离开当前房间。')
    const { maxMembers, ...values } = input
    const admission = await this.api('/api/rooms', 'POST', { ...values, maxParticipants: maxMembers })
    this.enter(admissionSchema.parse(admission))
  })

  joinRoom = (input: JoinRoomInput) => this.perform(async () => {
    if (this.active) throw new Error('请先离开当前房间。')
    const { roomId, ...values } = input
    const admission = await this.api(roomPath(validId(roomId)) + '/join', 'POST', values)
    this.enter(admissionSchema.parse(admission))
  })

  private enter({ room, self, resumeToken, ticket }: Admission) {
    if (typeof RTCPeerConnection === 'undefined') throw new Error('此浏览器不支持 WebRTC，请使用较新版本的浏览器。')
    const current: Connection = { id: room.id, resumeToken, username: self.username, attempt: 0 }
    this.active = current
    try {
      const mesh = new MeshTransport({
        roomId: room.id, selfId: self.participantId, username: self.username, settings: this.store.getState().settings,
        getTurn: async () => turnResponse.parse(await this.api('/api/turn/cloudflare/credentials', 'POST', { roomId: room.id })),
        sendSignal: (to, signal) => {
          if (this.active === current && current.socket?.readyState === WebSocket.OPEN) {
            current.socket.send(JSON.stringify({ type: 'signal', to, ...signal }))
          }
        },
        onChange: media => {
          if (current !== this.active) return
          this.store.setState({ media })
          this.syncMute(current)
        },
        onError: error => { if (this.active === current) this.store.setState({ error }) },
      })
      this.store.setState({
        room, members: [self], selfId: self.participantId, mesh, status: 'connecting', media: emptySnapshot,
      })
      this.openSocket(current, ticket)
      const path = '/room/' + room.id
      if (location.pathname !== path) history.pushState(null, '', path)
      void mesh.startMicrophone().catch(cause => { if (this.active === current) this.report(cause) })
    } catch (cause) {
      this.disconnect()
      void this.api(roomPath(room.id) + '/leave', 'POST', {}).catch(() => {})
      throw cause
    }
  }

  private openSocket(current: Connection, ticket: string) {
    const url = new URL('/ws/rooms/' + encodeURIComponent(current.id), location.origin)
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(url, ['meshchat', ticket])
    current.socket = socket
    const live = () => this.active === current && current.socket === socket
    current.timer = window.setTimeout(() => { if (live()) socket.close() }, 10_000)
    socket.onmessage = event => {
      if (!live() || typeof event.data !== 'string') return
      try {
        const message = socketMessage.parse(JSON.parse(event.data))
        const { mesh, members, status } = this.store.getState()
        if (message.type === 'error') {
          this.store.setState({ error: message.message })
        } else if (message.type === 'signal') {
          const { from, description, candidate, relay } = message
          void Promise.resolve(mesh?.receiveSignal(from, { description, candidate, relay }))
            .catch(cause => { if (live()) this.report(cause) })
        } else {
          clearTimeout(current.timer)
          current.attempt = 0
          const self = message.participants.find(person => person.participantId === message.selfId)
          if (!self || message.room.id !== current.id) throw new Error('房间成员信息无效。')
          current.username = self.username
          current.lastMuted = self.muted
          mesh?.setUsername(self.username)
          this.store.setState({
            room: message.room, members: message.participants, selfId: message.selfId, status: 'connected',
          })
          const peers = message.participants.filter(member => member.participantId !== message.selfId)
          const priorConnections = new Map(members.map(member => [member.participantId, member.connectionId]))
          const replaced = peers.filter(member => priorConnections.get(member.participantId) &&
            priorConnections.get(member.participantId) !== member.connectionId)
          mesh?.setPeers(peers.map(member => member.participantId), replaced.map(member => member.participantId))
          if (status === 'connecting') {
            mesh?.playMembershipSound('join')
          } else if (status === 'connected') {
            const onlineIds = new Set(message.participants.map(member => member.participantId))
            if (members.some(member => !onlineIds.has(member.participantId))) mesh?.playMembershipSound('leave')
            if (peers.some(member => !priorConnections.has(member.participantId))) mesh?.playMembershipSound('join')
          }
          this.syncMute(current)
        }
      } catch (cause) { this.report(cause) }
    }
    socket.onclose = ({ code }) => {
      if (!live()) return
      clearTimeout(current.timer)
      current.socket = undefined
      if (code === 4001) { this.expire(); return }
      const reasons: Record<number, string> = {
        4003: '房主已将你移出房间。', 4004: '房主已关闭房间。', 4009: '此会话已在其他页面进入房间。',
      }
      if (reasons[code]) { this.ended(reasons[code]); return }
      this.store.setState({ status: 'reconnecting' })
      this.store.getState().mesh?.setPeers([])
      this.retry(current)
    }
  }

  private retry(current: Connection) {
    if (this.active !== current) return
    if (current.attempt >= 10) { this.ended('连接已中断，请重新加入房间。'); return }
    const delay = Math.min(500 * 2 ** current.attempt++, 5_000) + Math.random() * 250
    current.timer = window.setTimeout(async () => {
      if (this.active !== current) return
      try {
        const admission = admissionSchema.parse(await this.api(roomPath(current.id) + '/join', 'POST', {
          username: current.username, resumeToken: current.resumeToken,
        }))
        if (this.active !== current) return
        current.resumeToken = admission.resumeToken
        this.openSocket(current, admission.ticket)
      } catch (cause) {
        if (this.active !== current) return
        if (cause instanceof ApiError && [400, 403, 404, 410, 423].includes(cause.status)) this.ended(cause.message)
        else this.retry(current)
      }
    }, delay)
  }

  private syncMute(current: Connection) {
    const { status, media } = this.store.getState()
    if (status === 'connected' && current.lastMuted !== media.muted && current.socket?.readyState === WebSocket.OPEN) {
      current.lastMuted = media.muted
      current.socket.send(JSON.stringify({ type: 'participant.update', muted: media.muted }))
    }
  }

  private disconnect(withLeaveSound = false) {
    const current = this.active
    this.active = undefined
    if (!current) return
    clearTimeout(current.timer)
    const socket = current.socket
    if (socket) {
      socket.onmessage = socket.onclose = null
      socket.close()
    }
    this.store.getState().mesh?.close(withLeaveSound)
    this.store.setState(disconnected)
    this.query.removeQueries({ queryKey: ['room', current.id] })
  }

  private home() {
    if (location.pathname !== '/') history.replaceState(null, '', '/')
  }

  private ended(error: string) {
    this.disconnect()
    this.home()
    this.store.setState({ error })
  }

  private async leave(navigate: boolean) {
    const current = this.active
    this.disconnect(Boolean(current))
    if (navigate) this.home()
    if (current) await this.api(roomPath(current.id) + '/leave', 'POST', {})
  }

  leaveRoom = () => this.perform(() => this.leave(true))

  private command(command: object) {
    const socket = this.active?.socket
    if (this.store.getState().status !== 'connected' || socket?.readyState !== WebSocket.OPEN) {
      const cause = new Error('信令服务正在连接，请稍后重试。')
      this.report(cause)
      throw cause
    }
    socket.send(JSON.stringify(command))
  }

  rename = async (username: string) => this.command({ type: 'participant.update', username })
  setLocked = async (locked: boolean) => this.command({ type: 'room.update', locked })
  changePassword = async (password: string) => this.command({ type: 'room.update', password })
  kick = async (participantId: string) => this.command({ type: 'participant.kick', participantId })

  closeRoom = () => this.perform(async () => {
    if (!this.active) return
    const current = this.active
    await this.api(roomPath(current.id), 'DELETE')
    if (current === this.active) this.disconnect()
    this.home()
    this.clearError()
  })

  inviteLink = async (): Promise<string> => {
    if (!this.active) throw new Error('请先加入房间。')
    try {
      const data = await this.api(roomPath(this.active.id) + '/invites', 'POST', {})
      return z.object({ url: z.string() }).parse(data).url
    } catch (cause) { this.report(cause); throw cause }
  }

  setMuted = async (muted: boolean) => {
    try { await this.store.getState().mesh?.setMuted(muted) }
    catch (cause) { this.report(cause); throw cause }
  }

  updateSettings = async (settings: MeshSettings) => {
    this.store.setState({ settings })
    saveSettings(settings)
    try { await this.store.getState().mesh?.setSettings(settings) }
    catch (cause) { this.report(cause); throw cause }
  }
}
