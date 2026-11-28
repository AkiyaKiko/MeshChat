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

export function newMemberToken() {
  return hex(crypto.getRandomValues(new Uint8Array(32)).buffer)
}

export async function hashMemberToken(token: string) {
  return hex(await crypto.subtle.digest('SHA-256', encoder.encode(token)))
}

export function readMemberToken(request: Request) {
  const match = /^Bearer ([a-f0-9]{64})$/i.exec(request.headers.get('Authorization') ?? '')
  if (!match) throw new ApiError(401, '房间成员凭证已失效，请重新加入。')
  return match[1]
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

// Keep room operations ordered while awaiting storage and Web Crypto.
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve()
  run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation)
    this.tail = result.catch(() => {})
    return result
  }
}
