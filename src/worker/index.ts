import { Hono } from 'hono'
import type { Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { ApiError, errorResponse, fail, issueSession, jsonObject, verifySession } from './security'
import type { Session } from './security'
export { RoomDurableObject } from './room'
export { SessionGuard } from './session'

type Bindings = Env & { TURN_KEY_ID?: string, TURN_KEY_API_TOKEN?: string }
type Worker = { Bindings: Bindings }
const app = new Hono<Worker>()

function roomId(input: unknown) {
  if (typeof input !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(input)) {
    throw new ApiError(404, '房间不存在或已结束。')
  }
  return input
}

function authenticate(c: Context<Worker>) {
  return verifySession(c.env.SESSION_SECRET, c.req.header('Authorization'))
}

async function readBody(c: Context<Worker>) {
  try { return jsonObject(await c.req.json()) }
  catch { throw new ApiError(400, '请提交有效的 JSON 对象。') }
}

function forward(env: Bindings, session: Session, path: string, data?: Record<string, unknown>) {
  return env.SESSIONS.getByName(session.userId).fetch('https://session' + path, {
    method: 'POST',
    headers: { 'X-User': session.userId, 'X-Expires': String(session.expiresAt), 'Content-Type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined,
  })
}

async function limit(c: Context<Worker>, key: string) {
  if (!(await c.env.ADMISSIONS.limit({ key })).success) throw new ApiError(429, '尝试过于频繁，请稍后再试。')
}

app.use('*', async (c, next) => {
  const url = new URL(c.req.url)
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    return fail(403, '请通过 HTTPS 访问 MeshChat。')
  }
  const origin = c.req.header('Origin')
  if (origin && origin !== url.origin) return fail(403, '请求来源无效。')
  return next()
})
app.use('/api/*', bodyLimit({ maxSize: 8192, onError: () => fail(413, '请求体过大。') }))
app.use('/api/*', async (c, next) => {
  await next()
  c.header('Cache-Control', 'no-store')
  c.header('Referrer-Policy', 'no-referrer')
})

app.get('/api/health', c => c.json({ ok: true }))
app.post('/api/auth/session', async c => {
  await limit(c, 'login:' + (c.req.header('CF-Connecting-IP') ?? 'local'))
  return c.json(await issueSession(c.env.SESSION_SECRET), 201)
})
app.delete('/api/auth/session', async c => forward(c.env, await authenticate(c), '/logout'))

app.post('/api/rooms', async c => {
  const session = await authenticate(c)
  await limit(c, 'create:' + session.userId)
  return forward(c.env, session, '/' + crypto.randomUUID() + '/create', await readBody(c))
})
app.get('/api/rooms/:id', c => c.env.ROOMS.getByName(roomId(c.req.param('id'))).fetch('https://room/info'))
app.post('/api/rooms/:id/join', async c => {
  const session = await authenticate(c)
  const id = roomId(c.req.param('id'))
  await limit(c, `join:${id}:${c.req.header('CF-Connecting-IP') ?? 'local'}`)
  await limit(c, `join:${id}:${session.userId}`)
  return forward(c.env, session, '/' + id + '/join', await readBody(c))
})
app.post('/api/rooms/:id/leave', async c => forward(c.env, await authenticate(c), '/' + roomId(c.req.param('id')) + '/leave'))
app.delete('/api/rooms/:id', async c => forward(c.env, await authenticate(c), '/' + roomId(c.req.param('id')) + '/close'))
app.post('/api/rooms/:id/invites', async c => {
  const id = roomId(c.req.param('id'))
  const authorized = await forward(c.env, await authenticate(c), '/' + id + '/member')
  if (!authorized.ok) return authorized
  return c.json({ url: new URL('/room/' + id, c.req.url).href })
})
app.get('/ws/rooms/:id', c => {
  const room = c.env.ROOMS.getByName(roomId(c.req.param('id')))
  return room.fetch(new Request('https://room/socket', c.req.raw))
})
app.post('/api/turn/cloudflare/credentials', async c => {
  const session = await authenticate(c)
  const id = roomId((await readBody(c)).roomId)
  const authorized = await forward(c.env, session, '/' + id + '/member')
  if (!authorized.ok) return authorized
  if (import.meta.env.DEV) return fail(503, '本地开发模式使用直连，可按需配置自定义 TURN。')
  await limit(c, 'turn:' + session.userId)
  const keyId = c.env.TURN_KEY_ID
  const token = c.env.TURN_KEY_API_TOKEN
  if (!keyId || !token) return fail(503, '此服务器尚未配置 Cloudflare TURN，可使用自定义 TURN。')
  const ttl = Math.min(3600, Math.floor((session.expiresAt - Date.now()) / 1000))
  if (ttl < 1) return fail(401, '临时会话已过期。')
  const expiresAt = Date.now() + ttl * 1000
  const response = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttl }), signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) return fail(502, 'Cloudflare TURN 凭证服务暂时不可用。')
  const data = jsonObject(await response.json())
  if (!Array.isArray(data.iceServers) || !data.iceServers.length) return fail(502, 'Cloudflare TURN 返回了无效的凭证。')
  return c.json({ iceServers: data.iceServers, expiresAt })
})
app.notFound(() => fail(404, '接口不存在。'))
app.onError(error => errorResponse(error))

export default app
