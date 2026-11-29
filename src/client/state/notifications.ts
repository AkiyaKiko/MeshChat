import { useEffect, useEffectEvent } from 'react'
import type { IncomingMessage } from './roomClient'
import { logger } from './debug'
import { dismissToast, pushToast, toasts } from './toasts'
import { useI18n } from '../i18n'

export function desktopPermission(): NotificationPermission | 'unsupported' {
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
}

export async function requestDesktopPermission() {
  const current = desktopPermission()
  if (current !== 'default') return current
  try {
    const permission = await Notification.requestPermission()
    logger.info('notifications', 'Notification permission changed', { permission })
    return permission
  }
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

export function deliverNotification(event: IncomingMessage, view: { hidden: boolean; viewingRoom: boolean; imagePreview?: string },
  callbacks: { toast(value: MessageToast): void; open(roomId: string): void }) {
  if (view.viewingRoom && !view.hidden) return
  logger.debug('notifications', 'Incoming message notification evaluated')
  const { message, room, settings } = event
  const chars = Array.from(message.content.replace(/\s+/g, ' '))
  const preview = message.type === 'image' || (message.type === 'rich' && !message.content.trim()) ? view.imagePreview ?? '发送了一张图片'
    : chars.length > 140 ? chars.slice(0, 140).join('') + '…' : chars.join('')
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
      logger.info('notifications', 'Displayed system notification')
      return
    } catch { /* Some browsers expose the API but only allow persistent notifications. */ }
  }
  toast()
}

export function useMessageNotifications(subscribe: (listener: (event: IncomingMessage) => void) => () => void,
  activeRoom: string | undefined, viewingRoom: string | undefined, onOpen: (roomId: string) => void) {
  const { t } = useI18n()
  const open = useEffectEvent(onOpen)
  const receive = useEffectEvent((event: IncomingMessage) => {
    deliverNotification(event, { hidden: document.hidden, viewingRoom: viewingRoom === event.room.id, imagePreview: t('发送了一张图片') }, {
      toast: item => {
        if (activeRoom !== item.roomId || viewingRoom === item.roomId) return
        pushToast({ type: 'info', key: 'message:' + item.id, title: item.roomName,
          description: item.username + ' · ' + item.preview, duration: Math.max(0, item.expiresAt - Date.now()),
          message: { roomId: item.roomId, open: () => open(item.roomId) } })
      },
      open: id => open(id),
    })
  })
  useEffect(() => subscribe(event => receive(event)), [subscribe])
  useEffect(() => {
    for (const item of toasts.getState().items) {
      if (item.message && (item.message.roomId !== activeRoom || item.message.roomId === viewingRoom)) dismissToast(item.id)
    }
  }, [activeRoom, viewingRoom])
}
