import { Hono } from 'hono'
import type { Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { ApiError, errorResponse, fail } from './security'
export { RoomDurableObject } from './room'

type Worker = { Bindings: Env }
const app = new Hono<Worker>()

function roomId(input: unknown) {
  if (typeof input !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(input)) {
    throw new ApiError(404, '房间不存在或已结束。')
  }
  return input
}

function forward(c: Context<Worker>, id: string, action: string) {
  return c.env.ROOMS.getByName(id).fetch(new Request('https://room' + action, c.req.raw))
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

app.post('/api/rooms', async c => {
  await limit(c, 'create:' + (c.req.header('CF-Connecting-IP') ?? 'local'))
  return forward(c, crypto.randomUUID(), '/create')
})
app.get('/api/rooms/:id', c => c.env.ROOMS.getByName(roomId(c.req.param('id'))).fetch('https://room/info'))
app.post('/api/rooms/:id/join', async c => {
  const id = roomId(c.req.param('id'))
  await limit(c, `join:${id}:${c.req.header('CF-Connecting-IP') ?? 'local'}`)
  return forward(c, id, '/join')
})
app.post('/api/rooms/:id/reconnect', async c => {
  const id = roomId(c.req.param('id'))
  await limit(c, `reconnect:${id}:${c.req.header('CF-Connecting-IP') ?? 'local'}`)
  return forward(c, id, '/reconnect')
})
app.post('/api/rooms/:id/leave', c => forward(c, roomId(c.req.param('id')), '/leave'))
app.patch('/api/rooms/:id', c => forward(c, roomId(c.req.param('id')), '/settings'))
app.post('/api/rooms/:id/kick', c => forward(c, roomId(c.req.param('id')), '/kick'))
app.delete('/api/rooms/:id', c => forward(c, roomId(c.req.param('id')), '/close'))
app.post('/api/rooms/:id/invites', async c => {
  const id = roomId(c.req.param('id'))
  const authorized = await forward(c, id, '/member')
  if (!authorized.ok) return authorized
  return c.json({ url: new URL('/room/' + id, c.req.url).href })
})
app.get('/ws/rooms/:id', c => forward(c, roomId(c.req.param('id')), '/socket'))
app.notFound(() => fail(404, '接口不存在。'))
app.onError(error => errorResponse(error))

export default app
