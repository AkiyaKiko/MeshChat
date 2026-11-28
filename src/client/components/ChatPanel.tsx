import { useEffect, useRef, useState } from 'react'
import { MessageSquare, Radio, Send } from 'lucide-react'
import { useI18n } from '../i18n'
import type { MeshChat } from '../state/useMeshChat'
import { EmojiPicker } from './EmojiPicker'
import { ChatImage, ImageComposer } from './ChatImage'
import { Button } from './ui/Button'

export function ChatPanel({ app }: { app: MeshChat }) {
  const { t, language, message } = useI18n()
  const [text, setText] = useState('')
  const [fail, setFail] = useState('')
  const log = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const selection = useRef<{ start: number; end: number } | undefined>(undefined)
  const atBottom = useRef(true)
  const mesh = app.mesh
  const messages = app.media.messages
  const chatPeers = Object.values(app.media.peers).filter(peer => peer.chatReady).length
  const typing = app.members.filter(member => app.media.typingUsers.includes(member.participantId)).map(member => member.username)
  useEffect(() => () => mesh?.setTyping(false), [mesh])
  useEffect(() => {
    if (!content.current) return
    const resize = new ResizeObserver(() => {
      if (atBottom.current && log.current) log.current.scrollTop = log.current.scrollHeight
    })
    resize.observe(content.current)
    return () => resize.disconnect()
  }, [])

  function remember() {
    const field = input.current
    if (field) selection.current = { start: field.selectionStart ?? text.length, end: field.selectionEnd ?? text.length }
  }
  function edit(next: string) {
    setText(next)
    mesh?.setTyping(Boolean(next.trim()))
  }
  function insert(emoji: string) {
    const { start, end } = selection.current ?? { start: text.length, end: text.length }
    const next = text.slice(0, start) + emoji + text.slice(end)
    if (next.length > 2000) return
    const caret = start + emoji.length
    selection.current = { start: caret, end: caret }
    edit(next)
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(caret, caret)
    })
  }

  return <section className="chat panel">
    <div className="panel-head"><h2><MessageSquare />{t('文字聊天')}</h2>
      <span>{app.media.syncing ? t('同步历史中…') : t('已连接 {count} 人', { count: chatPeers })}</span></div>
    <div ref={log} className="chat-log" role="log" aria-label={t('聊天记录')} onScroll={event => {
      const el = event.currentTarget
      atBottom.current = el.scrollHeight - el.clientHeight - el.scrollTop < 60
    }}>
      <div className="chat-content" ref={content}>
        {!messages.length && <div className="chat-empty"><Radio /><strong>{t('开始房间对话')}</strong><p>{t('发送第一条消息，它会直接传给已连接的成员。')}</p></div>}
        {messages.map(entry => <article className="message" key={entry.id}>
          <div><strong>{entry.username}</strong><time dateTime={new Date(entry.createdAt).toISOString()}>
            {new Date(entry.createdAt).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })}</time></div>
          {entry.type === 'image' && entry.image ? <ChatImage entry={entry} blob={mesh?.imageBlob(entry.id)} /> : <p>{entry.content}</p>}
          {entry.senderId === app.selfId && <small>{t('已送达 {count} 人', { count: entry.receivedBy.length })}</small>}
        </article>)}
      </div>
    </div>
    <form className="composer" onSubmit={event => {
      event.preventDefault()
      if (!text.trim() || !mesh) return
      atBottom.current = true
      try {
        mesh.sendChat(text.trim())
        setText('')
        setFail('')
        selection.current = undefined
      } catch (cause) { setFail(cause instanceof Error ? cause.message : '消息发送失败。') }
    }}>
      {fail && <p role="alert">{message(fail)}</p>}
      <p className="typing-indicator" aria-live="polite">{typing.length === 1
        ? t('{name} 正在输入…', { name: typing[0] })
        : typing.length > 1 ? t('{names} 正在输入…', { names: typing.join(language === 'en' ? ', ' : '、') }) : ''}</p>
      <div className="composer-controls">
        <EmojiPicker insert={insert} rememberSelection={remember} />
        <ImageComposer disabled={!mesh} send={async (image, signal) => {
          if (!mesh) throw new Error()
          atBottom.current = true
          await mesh.sendImage(image, signal)
        }} />
        <input ref={input} aria-label={t('聊天消息')} maxLength={2000} value={text}
          onBlur={() => { remember(); mesh?.setTyping(false) }} onSelect={remember}
          onChange={event => edit(event.target.value)} placeholder={t('输入消息…')} />
        <Button size="icon" disabled={!text.trim() || !mesh} aria-label={t('发送消息')}><Send size={17} /></Button>
      </div>
    </form>
  </section>
}
