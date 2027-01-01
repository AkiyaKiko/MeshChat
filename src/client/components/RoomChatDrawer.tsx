import { useEffect, useId, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { useI18n } from '../i18n'

const dragSlop = 7
const snapDistance = 44

export function RoomChatDrawer({ compact, open, setOpen, children }: {
  compact: boolean
  open: boolean
  setOpen(open: boolean): void
  children: ReactNode
}) {
  const { t } = useI18n()
  const panelId = useId()
  const layer = useRef<HTMLDivElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const handle = useRef<HTMLButtonElement>(null)
  const gesture = useRef<{ pointer: number; origin: number; travel: number } | null>(null)
  const suppressClick = useRef(false)
  const [offset, setOffset] = useState<number | null>(null)
  const [animated, setAnimated] = useState(false)

  useEffect(() => {
    const viewport = window.visualViewport
    const element = layer.current
    if (!compact || !viewport || !element) return
    const fitKeyboard = () => {
      const inset = viewport.scale === 1 ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0
      element.style.setProperty('--chat-keyboard-inset', inset + 'px')
    }
    viewport.addEventListener('resize', fitKeyboard)
    viewport.addEventListener('scroll', fitKeyboard)
    fitKeyboard()
    return () => {
      viewport.removeEventListener('resize', fitKeyboard)
      viewport.removeEventListener('scroll', fitKeyboard)
      element.style.removeProperty('--chat-keyboard-inset')
    }
  }, [compact])

  function begin(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0 || !sheet.current) return
    suppressClick.current = false
    gesture.current = {
      pointer: event.pointerId,
      origin: event.clientY,
      travel: Math.max(0, sheet.current.offsetHeight - event.currentTarget.offsetHeight),
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const drag = gesture.current
    if (!drag || drag.pointer !== event.pointerId) return
    const dy = event.clientY - drag.origin
    if (Math.abs(dy) < dragSlop && !suppressClick.current) return
    suppressClick.current = true
    setOffset(Math.max(0, Math.min(drag.travel, (open ? 0 : drag.travel) + dy)))
  }

  function end(event: PointerEvent<HTMLButtonElement>) {
    const drag = gesture.current
    if (!drag || drag.pointer !== event.pointerId) return
    gesture.current = null
    setOffset(null)
    if (event.type !== 'pointerup') return
    const dy = event.clientY - drag.origin
    if (Math.abs(dy) >= snapDistance) {
      suppressClick.current = true
      setAnimated(true)
      setOpen(dy < 0)
    }
  }

  return <div className="room-chat-layer" ref={layer} onKeyDown={event => {
    if (!compact || !open || event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return
    event.preventDefault()
    setAnimated(true)
    setOpen(false)
    handle.current?.focus()
  }}>
    <div className="room-chat-sheet" ref={sheet} data-open={open} data-animated={animated} data-dragging={compact && offset !== null}
      style={compact && offset !== null ? { transform: `translateY(${offset}px)` } : undefined}>
      <button type="button" className="room-chat-handle" ref={handle}
        aria-expanded={open} aria-controls={panelId}
        aria-label={t(open ? '收起聊天抽屉' : '展开聊天抽屉')}
        onPointerDown={begin} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
        onClick={event => {
          if (event.detail === 0 || !suppressClick.current) {
            setAnimated(true)
            setOpen(!open)
          }
          suppressClick.current = false
        }}>
        <span className="room-chat-grip" aria-hidden="true" />
        <span className="room-chat-handle-label">{open ? <ChevronDown size={16} /> : <ChevronUp size={16} />}{t('聊天和字幕')}</span>
      </button>
      <div id={panelId} className="room-chat-content" inert={compact && !open} aria-hidden={compact && !open ? true : undefined}>
        {children}
      </div>
    </div>
  </div>
}
