import { z } from 'zod'
import type { Language } from '../i18n'

export const sessionSchema = z.object({
  token: z.string().min(1),
  userId: z.string().min(1),
  expiresAt: z.number().positive(),
})
export type Session = z.infer<typeof sessionSchema>

const roomSchema = z.object({
  id: z.string(),
  name: z.string(),
  ownerId: z.string(),
  maxParticipants: z.number().int().min(1).max(20),
  participantCount: z.number().int().min(0).max(20),
  hasPassword: z.boolean(),
  locked: z.boolean(),
}).transform(({ maxParticipants, participantCount, ...room }) => ({
  ...room, maxMembers: maxParticipants, memberCount: participantCount,
}))
export type RoomInfo = z.output<typeof roomSchema>

const memberSchema = z.object({
  participantId: z.string(),
  username: z.string(),
  muted: z.boolean(),
  connectionId: z.string().optional(),
}).transform(member => ({
  ...member, userId: member.participantId.slice(member.participantId.lastIndexOf(':') + 1),
}))
export type Member = z.output<typeof memberSchema>

export const roomResponse = z.object({ room: roomSchema })
export const admissionSchema = z.object({
  room: roomSchema, self: memberSchema, ticket: z.string().min(1), resumeToken: z.string().min(1),
})
export type Admission = z.output<typeof admissionSchema>

export const socketMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('room.snapshot'), room: roomSchema,
    selfId: z.string(), participants: z.array(memberSchema).max(20),
  }),
  z.object({
    type: z.literal('signal'), from: z.string(),
    description: z.object({ type: z.enum(['offer', 'answer', 'pranswer', 'rollback']), sdp: z.string().optional() }).optional(),
    candidate: z.object({
      candidate: z.string().optional(), sdpMLineIndex: z.number().nullish(),
      sdpMid: z.string().nullish(), usernameFragment: z.string().nullish(),
    }).nullish(),
    relay: z.enum(['request', 'accept', 'decline']).optional(),
  }),
  z.object({ type: z.literal('error'), message: z.string() }),
])

export const turnResponse = z.object({
  expiresAt: z.number().positive(),
  iceServers: z.array(z.object({
    urls: z.union([z.string(), z.array(z.string())]),
    username: z.string().optional(), credential: z.string().optional(),
  })),
})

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
  const response = await fetch(path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal,
  })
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
