export interface Session {
  userId: string
  expiresAt: number
}

export class ApiError extends Error {
  constructor(public readonly status: number, message: string) { super(message) }
}

export const fail = (status: number, error: string) => Response.json({ error }, { status })

export function errorResponse(error: unknown) {
  return error instanceof ApiError ? fail(error.status, error.message) : fail(500, '服务暂时不可用，请重试。')
}

const encoder = new TextEncoder()
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('')
const fromHex = (value: string) => Uint8Array.from(value.match(/../g) ?? [], byte => parseInt(byte, 16))

async function hmac(secret: string) {
  if (!secret || encoder.encode(secret).length < 32) throw new ApiError(503, '服务器尚未配置有效的会话密钥。')
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

export async function issueSession(secret: string) {
  const userId = crypto.randomUUID()
  const expiresAt = Date.now() + 8 * 60 * 60 * 1000
  const claims = `v1.${userId}.${expiresAt}`
  const signature = await crypto.subtle.sign('HMAC', await hmac(secret), encoder.encode(claims))
  return { userId, expiresAt, token: `${claims}.${hex(signature)}` }
}

export async function verifySession(secret: string, header: string | undefined): Promise<Session> {
  const match = /^Bearer (v1\.([a-f0-9-]{36})\.(\d{13}))\.([a-f0-9]{64})$/.exec(header ?? '')
  if (!match || Number(match[3]) <= Date.now() || !await crypto.subtle.verify(
    'HMAC', await hmac(secret), fromHex(match[4]), encoder.encode(match[1]),
  )) throw new ApiError(401, '临时会话已失效，请重新登录。')
  return { userId: match[2], expiresAt: Number(match[3]) }
}

export type PasswordHash = { salt: string, verifier: string }

async function derive(password: string, salt: string) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits'])
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromHex(salt), iterations: 100000 }, key, 256)
}

export async function hashPassword(password: string): Promise<PasswordHash | null> {
  if (!password) return null
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)).buffer)
  return { salt, verifier: hex(await derive(password, salt)) }
}

export async function checkPassword(password: string, hash: PasswordHash) {
  return crypto.subtle.timingSafeEqual(await derive(password, hash.salt), fromHex(hash.verifier))
}

export function jsonObject(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new ApiError(400, '请求格式有误。')
  return input as Record<string, unknown>
}

export function label(value: unknown, max: number, field: string) {
  if (typeof value !== 'string' || !value.trim() || Array.from(value.trim()).length > max || /\p{Cc}/u.test(value)) {
    throw new ApiError(400, `${field}需为 1–${max} 个可显示字符。`)
  }
  return value.trim()
}

export function passwordInput(value: unknown) {
  if (value === undefined) return ''
  if (typeof value !== 'string' || Array.from(value).length > 128) throw new ApiError(400, '密码最多允许 128 个字符。')
  return value
}

// Serialize operations that cross a Web Crypto or another object's async boundary.
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve()
  run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation)
    this.tail = result.catch(() => {})
    return result
  }
}
