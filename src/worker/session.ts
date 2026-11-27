import { DurableObject } from 'cloudflare:workers'
import { SerialQueue, fail } from './security'

// Signatures establish identity. This object only tracks rooms during the session
// so logout can invalidate outstanding admissions and disconnect open sockets.
export class SessionGuard extends DurableObject<Env> {
  private queue = new SerialQueue()

  private async clearRooms(userId: string) {
    const rooms = await this.ctx.storage.list({ prefix: 'room:', limit: 16 })
    for (const key of rooms.keys()) {
      const room = this.env.ROOMS.getByName(key.slice(5))
      const response = await room.fetch('https://room/leave', { method: 'POST', headers: { 'X-User': userId } })
      if (!response.ok) throw new Error('Room cleanup failed')
      await this.ctx.storage.delete(key)
    }
    return rooms.size < 16
  }

  async fetch(request: Request) {
    return this.queue.run(async () => {
      const { pathname } = new URL(request.url)
      const expiresAt = Number(request.headers.get('X-Expires'))
      if (pathname === '/logout') {
        await this.ctx.storage.put('revoked', expiresAt)
        await this.ctx.storage.setAlarm(Date.now() + 1000)
        if (await this.clearRooms(this.ctx.id.name!)) await this.ctx.storage.setAlarm(expiresAt)
        return Response.json({ ok: true })
      }
      if (expiresAt <= Date.now() || await this.ctx.storage.get('revoked')) return fail(401, '临时会话已失效，请重新登录。')
      const [, roomId, action] = pathname.split('/')
      const room = this.env.ROOMS.getByName(roomId)
      const admitting = action === 'create' || action === 'join'
      const key = 'room:' + roomId
      const knownRoom = admitting && await this.ctx.storage.get(key)
      if (admitting && !knownRoom) {
        // Record the room before granting admission so retries and restarts cannot orphan a membership.
        await this.ctx.storage.put(key, true)
        await this.ctx.storage.setAlarm(expiresAt)
      }
      const response = await room.fetch(new Request('https://room/' + action, request))
      if ((admitting && !response.ok && !knownRoom) || response.ok && (action === 'leave' || action === 'close')) {
        await this.ctx.storage.delete(key)
      }
      return response
    })
  }

  async alarm() {
    await this.queue.run(async () => {
      const until = await this.ctx.storage.get<number>('revoked')
      if (until && until > Date.now()) {
        await this.ctx.storage.setAlarm(await this.clearRooms(this.ctx.id.name!) ? until : Date.now() + 1000)
      } else {
        // Each room independently enforces session expiry on its sockets and alarm.
        await this.ctx.storage.deleteAll()
      }
    })
  }
}
