import * as z from 'zod/mini'
import type { Language } from '../i18n'
import { logger } from './debug'

export const membershipSchema = z.object({
  memberToken: z.string().check(z.regex(/^[a-f0-9]{64}$/)),
  expiresAt: z.number().check(z.positive()),
})
export type Membership = z.infer<typeof membershipSchema>

const roomSchema = z.pipe(z.object({
  id: z.string(),
  name: z.string(),
  ownerId: z.string(),
  maxParticipants: z.int().check(z.minimum(1), z.maximum(20)),
  participantCount: z.int().check(z.minimum(0), z.maximum(20)),
  hasPassword: z.boolean(),
  locked: z.boolean(),
}), z.transform(({ maxParticipants, participantCount, ...room }) => ({
  ...room, maxMembers: maxParticipants, memberCount: participantCount,
})))
export type RoomInfo = z.output<typeof roomSchema>

const memberSchema = z.object({
  userId: z.string(),
  participantId: z.string(),
  username: z.string(),
  muted: z.boolean(),
  connectionId: z.optional(z.string()),
})
export type Member = z.output<typeof memberSchema>

export const roomResponse = z.object({ room: roomSchema })
export const reconnectSchema = z.object({
  room: roomSchema, self: memberSchema, ticket: z.string().check(z.minLength(1)), expiresAt: membershipSchema.shape.expiresAt,
})
export const admissionSchema = z.extend(reconnectSchema, { memberToken: membershipSchema.shape.memberToken })
export type Admission = z.output<typeof admissionSchema>

export const socketMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('room.snapshot'), room: roomSchema,
    selfId: z.string(), participants: z.array(memberSchema).check(z.maxLength(20)),
  }),
  z.object({
    type: z.literal('signal'), from: z.string(),
    description: z.optional(z.object({ type: z.enum(['offer', 'answer', 'pranswer', 'rollback']), sdp: z.optional(z.string()) })),
    candidate: z.nullish(z.object({
      candidate: z.optional(z.string()), sdpMLineIndex: z.nullish(z.number()),
      sdpMid: z.nullish(z.string()), usernameFragment: z.nullish(z.string()),
    })),
    relay: z.optional(z.enum(['request', 'accept', 'decline'])),
  }),
  z.object({ type: z.literal('error'), message: z.string() }),
  z.object({ type: z.literal('room.closed') }),
])

export class ApiError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export async function request(path: string, method = 'GET', token?: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
  const headers = new Headers({ Accept: 'application/json' })
  if (token) headers.set('Authorization', `Bearer ${token}`)
  if (body !== undefined) headers.set('Content-Type', 'application/json')
  const endpoint = path.replace(/^\/api\/rooms\/[^/]+/, '/api/rooms/:id')
  const start = performance.now()
  let response: Response
  try {
    response = await fetch(path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal,
    })
  } catch (error) {
    if (!signal?.aborted) logger.warn('api', 'Request could not reach server', { method, endpoint, duration: Math.round(performance.now() - start) })
    throw error
  }
  logger[response.ok ? 'debug' : 'warn']('api', 'Request completed', { method, endpoint, status: response.status, duration: Math.round(performance.now() - start) })
  const data = response.status === 204 ? null : await response.json().catch(() => null)
  if (!response.ok) {
    throw new ApiError(typeof data?.error === 'string' ? data.error : `请求失败（${response.status}）`, response.status)
  }
  return data
}

/** Accept a bare ID or an invitation belonging to this MeshChat deployment. */
export function parseRoomId(value: string): string | null {
  const clean = value.trim()
  if (/^[a-zA-Z0-9_-]{1,128}$/.test(clean)) return clean
  try {
    const url = new URL(clean, location.origin)
    if (url.origin !== location.origin || url.username || url.password) return null
    return url.pathname.match(/^\/room\/([a-zA-Z0-9_-]{1,128})\/?$/)?.[1] ?? null
  } catch {
    return null
  }
}

export function randomUsername(language: Language = 'zh-CN'): string {
  const names = {
    'zh-CN': ['夜航员', '云雀', '海獭', '飞鱼', '白鲸', '雪鸮', '星野', '信天翁'],
    en: ['Night Pilot', 'Lark', 'Otter', 'Flying Fish', 'Beluga', 'Snowy Owl', 'Starlight', 'Albatross'],
    ja: ['夜間飛行', 'ヒバリ', 'ラッコ', 'トビウオ', 'シロイルカ', 'シロフクロウ', '星空', 'アホウドリ'],
  }[language]
  const [choice, number] = crypto.getRandomValues(new Uint32Array(2))
  return names[choice % names.length] + String(number % 1000).padStart(3, '0')
}
