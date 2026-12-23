import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from 'zustand'
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from 'lucide-react'
import { dismissToast, pauseToast, toasts, type Toast } from '../state/toasts'
import { useI18n } from '../i18n'
import { motionProps } from '../lib/komponents-motion'

const icons = { success: CircleCheck, info: Info, warning: TriangleAlert, error: CircleAlert }

export function ToastHost() {
  const { t } = useI18n()
  const items = useStore(toasts, state => state.items)
  const [target, setTarget] = useState<HTMLElement>(() => document.body)
  useEffect(() => {
    const update = () => {
      const dialogs = document.querySelectorAll<HTMLDialogElement>('dialog[open]')
      setTarget(dialogs[dialogs.length - 1] ?? document.body)
    }
    window.addEventListener('meshchat:dialog', update)
    update()
    return () => window.removeEventListener('meshchat:dialog', update)
  }, [])
  return createPortal(<section className="toast-host">
    <aside aria-live="polite" aria-label={t('消息通知')} className="toast-stack">
      {items.filter(item => item.message).map(item => <ToastCard key={item.id} item={item} />)}
    </aside>
    <div aria-live="polite" aria-label={t('应用通知')} className="toast-stack">
      {items.filter(item => !item.message).map(item => <ToastCard key={item.id} item={item} />)}
    </div>
  </section>, target)
}

function ToastCard({ item }: { item: Toast }) {
  const { t } = useI18n()
  const Icon = icons[item.type]
  useEffect(() => () => {
    pauseToast(item.id, 'hover', false)
    pauseToast(item.id, 'focus', false)
  }, [item.id])
  return <div className={'app-toast toast-' + item.type} {...motionProps({ motion: 'slide-up', motionDuration: 180 })}
    role={item.type === 'error' ? 'alert' : 'status'}
    onMouseEnter={() => pauseToast(item.id, 'hover', true)} onMouseLeave={() => pauseToast(item.id, 'hover', false)}
    onFocus={() => pauseToast(item.id, 'focus', true)}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) pauseToast(item.id, 'focus', false) }}>
    <Icon size={19} aria-hidden="true" />
    {item.message ? <button type="button" className="toast-message" onClick={() => {
      dismissToast(item.id)
      item.message?.open()
    }}><strong>{item.title}</strong><span>{item.description}</span></button>
    : <div><strong>{item.title}</strong>{item.description && <p>{item.description}</p>}
      {item.action && <button type="button" className="text-action" onClick={() => {
        dismissToast(item.id)
        item.action?.run()
      }}>{item.action.label}</button>}
    </div>}
    <button type="button" className="toast-dismiss" aria-label={t('关闭通知')} onClick={() => dismissToast(item.id)}><X size={16} /></button>
  </div>
}
