import type { QueryClient } from '@tanstack/react-query'
import { createStore, type StoreApi } from 'zustand/vanilla'
import * as z from 'zod/mini'
import { logger } from './debug'
import { MeshTransport } from '../rtc'
import { emptySnapshot, type ChatMessage, type MeshSettings, type MeshSnapshot } from '../rtc/types'
import { readActiveRoom, readMembership, readSettings, saveActiveRoom, saveMembership, saveSettings } from './preferences'
import { captionPush, runningCaptionsConfig, setCaptionNames, startCaptions, stopCaptions } from './captions'
import {
  admissionSchema, ApiError, parseRoomId, reconnectSchema, request, roomResponse,
  socketMessage, type Admission, type Member, type Membership, type RoomInfo,
} from './protocol'

interface CreateRoomInput {
  name: string
  username: string
  password?: string
  maxMembers: number
}

interface JoinRoomInput {
  roomId: string
  username: string
  password?: string
}

interface ClientState {
  busy: boolean
  restoring: boolean
  error: string | null
  departedRoomId: string | null
  room: RoomInfo | null
  members: Member[]
  selfId: string | null
  status: 'idle' | 'connecting' | 'connected' | 'reconnecting'
  mesh: MeshTransport | null
  media: MeshSnapshot
  settings: MeshSettings
  captionsEnabled: boolean
}

interface Connection {
  id: string
  membership: Membership
  socket?: WebSocket
  timer?: number
  attempt: number
  lastMuted?: boolean
}

export interface IncomingMessage {
  room: RoomInfo
  message: ChatMessage
  settings: MeshSettings
  playSound(): void
}

const expiredMessage = '房间成员凭证已失效，请重新加入。'
const disconnected = {
  room: null, members: [], selfId: null, status: 'idle' as const, mesh: null, media: emptySnapshot,
  captionsEnabled: false,
}

function messageOf(cause: unknown) {
  if (cause instanceof DOMException && cause.name === 'NotAllowedError') return '麦克风权限未开启，可以继续文字聊天。'
  if (cause instanceof DOMException && cause.name === 'NotFoundError') return '未找到可用的麦克风，可以继续文字聊天。'
  if (cause instanceof TypeError) return '连接失败，请检查网络后重试。'
  if (cause instanceof z.core.$ZodError) return '服务返回了无法识别的数据，请刷新后重试。'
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
  readonly store: StoreApi<ClientState>
  private active?: Connection
  private requests = new AbortController()
  private expiryTimer?: number
  private query: QueryClient
  private messageListeners = new Set<(event: IncomingMessage) => void>()

  constructor(query: QueryClient) {
    this.query = query
    this.store = createStore<ClientState>(() => ({
      ...disconnected, busy: false, restoring: true, error: null, departedRoomId: null, settings: readSettings(),
    }))
  }

  start() {
    this.requests = new AbortController()
    try { sessionStorage.removeItem('meshchat.session.v1') } catch { /* Storage may be unavailable. */ }
    window.addEventListener('pagehide', this.onPageHide)
    window.addEventListener('pageshow', this.onPageShow)
    this.restoreMembership()
    return () => {
      window.removeEventListener('pagehide', this.onPageHide)
      window.removeEventListener('pageshow', this.onPageShow)
      this.requests.abort()
      this.disconnect()
    }
  }

  private onPageHide = () => {
    // Close local devices on bfcache entry too. The server observes the socket close.
    this.requests.abort()
    this.disconnect()
  }

  private onPageShow = (event: PageTransitionEvent) => {
    if (!event.persisted) return
    this.requests = new AbortController()
    this.restoreMembership()
  }

  private restoreMembership() {
    const signal = this.requests.signal
    this.store.setState({ restoring: true })
    void this.restore().finally(() => {
      if (!signal.aborted) this.store.setState({ restoring: false })
    })
  }

  private async restore() {
    const savedId = readActiveRoom()
    const id = savedId ?? parseRoomId(location.pathname)
    if (!id || this.active || this.store.getState().busy) return
    const membership = readMembership(id)
    if (!membership) { saveActiveRoom(null); return }
    const signal = this.requests.signal
    const canRestore = () => !signal.aborted && !this.active && !this.store.getState().busy
    try {
      logger.info('room', 'Attempting to restore room')
      const resumed = reconnectSchema.parse(await request(roomPath(id) + '/reconnect', 'POST', membership.memberToken, undefined, signal))
      if (canRestore()) this.enter({ ...resumed, memberToken: membership.memberToken })
    } catch (cause) {
      if (!canRestore()) return
      if (cause instanceof ApiError && [401, 404].includes(cause.status)) {
        saveMembership(id, null)
        saveActiveRoom(null)
      }
      else this.report(cause)
    }
  }

  subscribeMessages = (listener: (event: IncomingMessage) => void) => {
    this.messageListeners.add(listener)
    return () => { this.messageListeners.delete(listener) }
  }

  private async api(current: Connection, action: string, method: string, body?: unknown) {
    try {
      return await request(roomPath(current.id) + action, method, current.membership.memberToken, body, this.requests.signal)
    } catch (cause) {
      if (cause instanceof ApiError && [401, 404].includes(cause.status) && this.active === current) this.ended(cause.message)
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

  checkRoom = (value: string): Promise<RoomInfo> => {
    const id = validId(value)
    return this.query.fetchQuery({
      queryKey: ['room', id], staleTime: 0, gcTime: 60_000, retry: false,
      queryFn: async ({ signal }) => {
        const controller = new AbortController()
        const abort = () => controller.abort()
        const timer = setTimeout(abort, 8000)
        signal.addEventListener('abort', abort, { once: true })
        if (signal.aborted) abort()
        try {
          return roomResponse.parse(await request(roomPath(id), 'GET', undefined, undefined, controller.signal)).room
        } finally {
          clearTimeout(timer)
          signal.removeEventListener('abort', abort)
        }
      },
    })
  }

  lookupRoom = async (value: string): Promise<RoomInfo> => {
    try {
      return await this.checkRoom(value)
    } catch (cause) {
      this.report(cause)
      throw cause
    }
  }

  createRoom = (input: CreateRoomInput) => this.perform(async () => {
    if (this.active) throw new Error('请先离开当前房间。')
    logger.info('room', 'Creating room')
    const { maxMembers, ...values } = input
    const admission = await request('/api/rooms', 'POST', undefined, { ...values, maxParticipants: maxMembers }, this.requests.signal)
    return this.enter(admissionSchema.parse(admission))
  })

  joinRoom = (input: JoinRoomInput) => this.perform(async () => {
    if (this.active) throw new Error('请先离开当前房间。')
    logger.info('room', 'Joining room')
    const { roomId, ...values } = input
    const admission = await request(roomPath(validId(roomId)) + '/join', 'POST', undefined, values, this.requests.signal)
    return this.enter(admissionSchema.parse(admission))
  })

  private enter({ room, self, memberToken, expiresAt, ticket }: Admission) {
    const membership = { memberToken, expiresAt }
    const current: Connection = { id: room.id, membership, attempt: 0 }
    this.active = current
    try {
      if (typeof RTCPeerConnection === 'undefined') throw new Error('此浏览器不支持 WebRTC，请使用较新版本的浏览器。')
      const mesh = new MeshTransport({
        roomId: room.id, selfId: self.participantId, username: self.username, settings: this.store.getState().settings,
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
        onMessage: message => {
          const { room, members, settings, mesh } = this.store.getState()
          if (current !== this.active || !room || !mesh) return
          const sender = members.find(member => member.participantId === message.senderId)
          if (!sender) return
          const event: IncomingMessage = { room, message: { ...message, username: sender.username },
            settings, playSound: () => mesh.playMessageSound() }
          for (const listener of this.messageListeners) listener(event)
        },
      })
      this.store.setState({
        room, members: [self], selfId: self.participantId, mesh, status: 'connecting', media: emptySnapshot, departedRoomId: null,
        captionsEnabled: false,
      })
      this.syncCaptions()
      this.openSocket(current, ticket)
      saveMembership(room.id, membership)
      saveActiveRoom(room.id)
      this.expiryTimer = window.setTimeout(() => {
        if (this.active === current) this.ended(expiredMessage)
      }, Math.max(0, expiresAt - Date.now()))
      void mesh.startMicrophone().catch(cause => { if (this.active === current) this.report(cause) })
      return room.id
    } catch (cause) {
      this.disconnect()
      saveMembership(room.id, null)
      saveActiveRoom(null)
      void this.api(current, '/leave', 'POST').catch(() => {})
      throw cause
    }
  }

  private openSocket(current: Connection, ticket: string) {
    const url = new URL('/ws/rooms/' + encodeURIComponent(current.id), location.origin)
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(url, ['meshchat', ticket])
    logger.info('room', 'Opening room WebSocket')
    current.socket = socket
    const live = () => this.active === current && current.socket === socket
    current.timer = window.setTimeout(() => { if (live()) socket.close() }, 10_000)
    socket.onmessage = event => {
      if (!live() || typeof event.data !== 'string') return
      try {
        const message = socketMessage.parse(JSON.parse(event.data))
        const { mesh, members, status } = this.store.getState()
        if (message.type === 'room.closed') {
          this.ended('房主已关闭房间。')
        } else if (message.type === 'error') {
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
          current.lastMuted = self.muted
          mesh?.setUsername(self.username)
          this.store.setState({
            room: message.room, members: message.participants, selfId: message.selfId, status: 'connected',
          })
          this.syncCaptions()
          if (status !== 'connected') logger.info('room', 'Signaling connected', { members: message.participants.length })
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
      logger.info('room', 'Room WebSocket disconnected', { code })
      clearTimeout(current.timer)
      current.socket = undefined
      const reasons: Record<number, string> = {
        4001: expiredMessage, 4003: '房主已将你移出房间。',
        4004: '房主已关闭房间。', 4009: '此成员已在其他页面连接。',
      }
      if (reasons[code]) { this.ended(reasons[code]); return }
      this.store.setState({ status: 'reconnecting' })
      this.store.getState().mesh?.setTyping(false)
      this.store.getState().mesh?.setPeers([])
      this.retry(current)
    }
  }

  private retry(current: Connection) {
    if (this.active !== current) return
    if (current.attempt >= 10) { this.ended('连接已中断，请重新加入房间。'); return }
    const delay = Math.min(500 * 2 ** current.attempt++, 5_000) + Math.random() * 250
    logger.debug('room', 'Signaling reconnect scheduled', { attempt: current.attempt })
    current.timer = window.setTimeout(async () => {
      if (this.active !== current) return
      try {
        const admission = reconnectSchema.parse(await this.api(current, '/reconnect', 'POST'))
        if (this.active !== current) return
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

  private disconnect(withLeaveSound = false, membershipEnded = false) {
    const current = this.active
    this.active = undefined
    if (!current) return
    clearTimeout(this.expiryTimer)
    clearTimeout(current.timer)
    const socket = current.socket
    if (socket) {
      socket.onmessage = socket.onclose = null
      socket.close()
    }
    this.store.getState().mesh?.close(withLeaveSound)
    stopCaptions()
    this.store.setState(membershipEnded ? { ...disconnected, departedRoomId: current.id } : disconnected)
    this.query.removeQueries({ queryKey: ['room', current.id] })
  }

  private ended(error: string) {
    logger.info('room', 'Room ended')
    if (this.active) saveMembership(this.active.id, null)
    saveActiveRoom(null)
    this.disconnect(false, true)
    this.store.setState({ error })
  }

  leaveRoom = (expectedId?: string) => this.perform(async () => {
    const current = this.active
    if (!current || (expectedId && current.id !== expectedId)) return
    logger.info('room', 'Leaving room')
    this.disconnect(Boolean(current), true)
    saveMembership(current.id, null)
    saveActiveRoom(null)
    await this.api(current, '/leave', 'POST')
  })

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
  private manage = (action: string, method: string, body: object) => this.perform(async () => {
    if (!this.active) throw new Error('请先加入房间。')
    await this.api(this.active, action, method, body)
  })

  setLocked = (locked: boolean) => this.manage('', 'PATCH', { locked })
  changePassword = (password: string) => this.manage('', 'PATCH', { password })
  kick = (participantId: string) => this.manage('/kick', 'POST', { participantId })

  closeRoom = () => this.perform(async () => {
    if (!this.active) return
    const current = this.active
    logger.info('room', 'Closing room as host')
    await this.api(current, '', 'DELETE')
    saveMembership(current.id, null)
    if (current === this.active) {
      saveActiveRoom(null)
      this.disconnect(false, true)
    }
    this.clearError()
  })

  inviteLink = async (): Promise<string> => {
    if (!this.active) throw new Error('请先加入房间。')
    try {
      const data = await this.api(this.active, '/invites', 'POST')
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
    this.syncCaptions()
  }

  setCaptionsEnabled = (captionsEnabled: boolean) => {
    const state = this.store.getState()
    if (!state.mesh || state.captionsEnabled === captionsEnabled) return
    this.store.setState({ captionsEnabled })
    this.syncCaptions()
  }

  private syncCaptions() {
    const { mesh, members, room, settings, captionsEnabled } = this.store.getState()
    if (!mesh || !room || !captionsEnabled) {
      mesh?.setCaptionSink(null)
      stopCaptions()
      return
    }
    mesh.setCaptionSink(captionPush)
    setCaptionNames(new Map(members.map(member => [member.participantId, member.username])))
    const running = runningCaptionsConfig()
    if (!running || running.roomId !== room.id || running.lang !== settings.asrLang || running.threads !== settings.asrThreads) {
      startCaptions(room.id, settings.asrLang, settings.asrThreads)
    }
  }
}
