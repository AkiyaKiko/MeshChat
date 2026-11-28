import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultSettings, type MeshSettings } from '../../src/client/rtc/types'
import { deliverNotification, desktopPermission, requestDesktopPermission } from '../../src/client/state/notifications'
import type { IncomingMessage } from '../../src/client/state/roomClient'

class MockNotification {
  static permission: NotificationPermission = 'default'
  static requestPermission = vi.fn(async () => 'granted' as const)
  static latest: MockNotification | undefined
  onclick?: () => void
  onerror?: () => void
  close = vi.fn()

  constructor(readonly title: string, readonly options: NotificationOptions) { MockNotification.latest = this }
}

function fixture(overrides: Partial<MeshSettings> = {}) {
  const event: IncomingMessage = {
    room: { id: 'room', name: 'Room', ownerId: 'owner', memberCount: 2, maxMembers: 20, hasPassword: false, locked: false },
    message: { id: 'message', roomId: 'room', content: 'hello', senderId: 'room:alice', username: 'Alice', createdAt: 1, type: 'text', receivedBy: [] },
    settings: { ...defaultSettings, ...overrides }, playSound: vi.fn(),
  }
  return { event, open: vi.fn(), toast: vi.fn() }
}

const lobby = { hidden: false, viewingRoom: false }
const hidden = { hidden: true, viewingRoom: true }

describe('message delivery', () => {
  afterEach(() => {
    MockNotification.permission = 'default'
    MockNotification.latest = undefined
    MockNotification.requestPermission.mockClear()
    vi.unstubAllGlobals()
  })

  it('keeps the sound and toast switches independent and stays quiet in the visible room', () => {
    const quietRoom = fixture()
    deliverNotification(quietRoom.event, { ...lobby, viewingRoom: true }, quietRoom)
    expect(quietRoom.event.playSound).not.toHaveBeenCalled()
    expect(quietRoom.toast).not.toHaveBeenCalled()
    const soundOnly = fixture({ inAppNotificationsEnabled: false })
    deliverNotification(soundOnly.event, lobby, soundOnly)
    expect(soundOnly.event.playSound).toHaveBeenCalledOnce()
    expect(soundOnly.toast).not.toHaveBeenCalled()
    const toastOnly = fixture({ messageSoundEnabled: false })
    deliverNotification(toastOnly.event, lobby, toastOnly)
    expect(toastOnly.event.playSound).not.toHaveBeenCalled()
    expect(toastOnly.toast).toHaveBeenCalledWith(expect.objectContaining({ roomName: 'Room', username: 'Alice', preview: 'hello' }))
  })

  it('prefers a granted system notification on hidden pages and opens the room on click', () => {
    vi.stubGlobal('Notification', MockNotification)
    const focus = vi.fn()
    vi.stubGlobal('window', { focus })
    MockNotification.permission = 'granted'
    const state = fixture({ desktopNotificationsEnabled: true })
    deliverNotification(state.event, hidden, state)
    expect(state.event.playSound).toHaveBeenCalledOnce()
    expect(state.toast).not.toHaveBeenCalled()
    const notification = MockNotification.latest!
    expect(notification.title).toBe('Room')
    expect(notification.options).toMatchObject({ silent: true, body: 'Alice · hello' })
    notification.onclick?.()
    expect(notification.close).toHaveBeenCalledOnce()
    expect(focus).toHaveBeenCalledOnce()
    expect(state.open).toHaveBeenCalledWith('room')
    const audibleSystem = fixture({ desktopNotificationsEnabled: true, silentDesktopNotifications: false, messageSoundEnabled: false })
    deliverNotification(audibleSystem.event, hidden, audibleSystem)
    expect(MockNotification.latest?.options.silent).toBe(false)
    expect(audibleSystem.event.playSound).not.toHaveBeenCalled()
  })

  it('degrades gracefully without the API or when the silent option throws', () => {
    vi.stubGlobal('Notification', undefined)
    expect(desktopPermission()).toBe('unsupported')
    const unsupported = fixture({ desktopNotificationsEnabled: true })
    deliverNotification(unsupported.event, hidden, unsupported)
    expect(unsupported.toast).toHaveBeenCalledOnce()
    vi.stubGlobal('Notification', class extends MockNotification {
      constructor(title: string, options: NotificationOptions) {
        if (options.silent !== undefined) throw new TypeError('silent option unavailable')
        super(title, options)
      }
    })
    MockNotification.permission = 'granted'
    const fallback = fixture({ desktopNotificationsEnabled: true })
    deliverNotification(fallback.event, hidden, fallback)
    expect(MockNotification.latest?.options.silent).toBeUndefined()
    expect(fallback.toast).not.toHaveBeenCalled()
  })

  it('requests permission only on explicit action and does not prompt after denial', async () => {
    vi.stubGlobal('Notification', MockNotification)
    const state = fixture({ desktopNotificationsEnabled: true })
    expect(desktopPermission()).toBe('default')
    deliverNotification(state.event, hidden, state)
    expect(state.toast).toHaveBeenCalledOnce()
    expect(MockNotification.requestPermission).not.toHaveBeenCalled()
    expect(await requestDesktopPermission()).toBe('granted')
    expect(MockNotification.requestPermission).toHaveBeenCalledOnce()
    MockNotification.permission = 'denied'
    expect(await requestDesktopPermission()).toBe('denied')
    expect(MockNotification.requestPermission).toHaveBeenCalledOnce()
  })
})
