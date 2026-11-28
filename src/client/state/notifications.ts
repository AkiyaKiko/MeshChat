import { useEffect, useEffectEvent, useState } from 'react'
import type { IncomingMessage } from './roomClient'

export function desktopPermission(): NotificationPermission | 'unsupported' {
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
}

export async function requestDesktopPermission() {
  const current = desktopPermission()
  if (current !== 'default') return current
  try { return await Notification.requestPermission() }
  catch { return desktopPermission() }
}

export interface MessageToast {
  id: string
  roomId: string
  roomName: string
  username: string
  preview: string
  expiresAt: number
}

export function deliverNotification(event: IncomingMessage, view: { hidden: boolean; viewingRoom: boolean },
  callbacks: { toast(value: MessageToast): void; open(roomId: string): void }) {
  if (view.viewingRoom && !view.hidden) return
  const { message, room, settings } = event
  const chars = Array.from(message.content.replace(/\s+/g, ' '))
  const preview = chars.length > 140 ? chars.slice(0, 140).join('') + '…' : chars.join('')
  const toast = () => {
    if (settings.inAppNotificationsEnabled) callbacks.toast({
      id: message.id, roomId: room.id, roomName: room.name, username: message.username, preview, expiresAt: Date.now() + 6500,
    })
  }
  if (settings.messageSoundEnabled) event.playSound()
  if (view.hidden && settings.desktopNotificationsEnabled && desktopPermission() === 'granted') {
    const options = { body: message.username + ' · ' + preview, tag: 'meshchat:' + room.id }
    try {
      let notification: Notification
      try { notification = new Notification(room.name, { ...options, silent: settings.silentDesktopNotifications }) }
      catch { notification = new Notification(room.name, options) }
      notification.onclick = () => {
        notification.close()
        window.focus()
        callbacks.open(room.id)
      }
      notification.onerror = toast
      return
    } catch { /* Some browsers expose the API but only allow persistent notifications. */ }
  }
  toast()
}

export function useMessageNotifications(subscribe: (listener: (event: IncomingMessage) => void) => () => void,
  isViewing: (roomId: string) => boolean, onOpen: (roomId: string) => void) {
  const [toasts, setToasts] = useState<MessageToast[]>([])
  const open = useEffectEvent(onOpen)
  const receive = useEffectEvent((event: IncomingMessage) => {
    deliverNotification(event, { hidden: document.hidden, viewingRoom: isViewing(event.room.id) }, {
      toast: item => setToasts(items => [...items, item].slice(-3)),
      open: id => open(id),
    })
  })
  useEffect(() => subscribe(event => receive(event)), [subscribe])
  useEffect(() => {
    if (!toasts.length) return
    const timeout = window.setTimeout(() => setToasts(items => items.filter(item => item.expiresAt > Date.now())),
      Math.max(0, toasts[0].expiresAt - Date.now()))
    return () => clearTimeout(timeout)
  }, [toasts])
  return { toasts, dismiss: (id: string) => setToasts(items => items.filter(item => item.id !== id)) }
}
