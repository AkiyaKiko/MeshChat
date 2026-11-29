import { Fragment, useEffect, useRef } from 'react'
import { MessageSquare, Radio } from 'lucide-react'
import { useI18n } from '../i18n'
import type { MeshChat } from '../state/useMeshChat'
import { ChatImage } from './ChatImage'
import { RichComposer } from './RichComposer'

export function ChatPanel({ app }: { app: MeshChat }) {
  const { t, language } = useI18n()
  const log = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const mesh = app.mesh
  const messages = app.media.messages
  const chatPeers = Object.values(app.media.peers).filter(peer => peer.chatReady).length
  const typing = app.members.filter(member => app.media.typingUsers.includes(member.participantId)).map(member => member.username)
  useEffect(() => {
    if (!content.current) return
    const resize = new ResizeObserver(() => {
      if (atBottom.current && log.current) log.current.scrollTop = log.current.scrollHeight
    })
    resize.observe(content.current)
    return () => resize.disconnect()
  }, [])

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
          <div className="message-meta"><strong>{entry.username}</strong><time dateTime={new Date(entry.createdAt).toISOString()}>
            {new Date(entry.createdAt).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })}</time></div>
          {entry.type === 'rich' ? <div className="message-body">
            {entry.segments?.map((part, index) => part.type === 'text' ? <Fragment key={index}>{part.text}</Fragment>
              : <ChatImage key={part.image.id} image={part.image} username={entry.username} presentation={part.presentation}
                status={entry.attachmentTransfers?.[part.image.id]} blob={mesh?.imageBlob(part.image.id)}
                canSaveMeme={entry.senderId !== app.selfId} />)}
          </div> : entry.type === 'image' && entry.image
            ? <ChatImage image={entry.image} username={entry.username} status={entry.imageTransfer} blob={mesh?.imageBlob(entry.image.id)}
              canSaveMeme={entry.senderId !== app.selfId} />
            : <p>{entry.content}</p>}
          {entry.senderId === app.selfId && <small>{t('已送达 {count} 人', { count: entry.receivedBy.length })}</small>}
        </article>)}
      </div>
    </div>
    <p className="typing-indicator" aria-live="polite">{typing.length === 1
      ? t('{name} 正在输入…', { name: typing[0] })
      : typing.length > 1 ? t('{names} 正在输入…', { names: typing.join(language === 'en' ? ', ' : '、') }) : ''}</p>
    <RichComposer mesh={mesh} beforeSend={() => { atBottom.current = true }} />
  </section>
}
