import { Fragment, useEffect, useRef, useSyncExternalStore } from 'react'
import { Captions, MessageSquare, PictureInPicture2, Radio } from 'lucide-react'
import { useI18n } from '../i18n'
import type { MeshChat } from '../state/useMeshChat'
import { ChatImage } from './ChatImage'
import { RichComposer } from './RichComposer'
import { CaptionTimeline } from './CaptionTimeline'
import { captionState, subscribeCaptions } from '../state/captions'

function DockedCaptions({ app }: { app: MeshChat }) {
  const { t } = useI18n()
  const state = useSyncExternalStore(subscribeCaptions, captionState)
  return <div className="docked-captions">
    {state.status === 'error' && <p role="status" className="caption-status caption-error">{t('字幕出错')}</p>}
    {state.status === 'starting' && <p role="status" className="caption-status">{t('启动中…')}</p>}
    {state.status === 'downloading' && <p role="status" className="caption-status">{t('加载模型… {name}', { name: state.detail })}</p>}
    <CaptionTimeline roomId={app.room!.id} selfId={app.selfId} />
  </div>
}

export function ChatPanel({ app, captions, showCaptions, undock }: {
  app: MeshChat; captions: boolean; showCaptions(visible: boolean): void; undock?(): void;
}) {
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
    <div className="panel-head chat-head">
      <nav className="chat-tabs" aria-label={t('聊天栏视图')}>
        <button type="button" aria-pressed={!captions} onClick={() => showCaptions(false)}><MessageSquare size={15} />{t('文字聊天')}</button>
        <button type="button" aria-pressed={captions} onClick={() => {
          if (!app.captionsEnabled) app.setCaptionsEnabled(true)
          showCaptions(true)
        }}><Captions size={15} />{t('字幕')}</button>
      </nav>
      {captions ? undock && <button type="button" className="chat-popout" aria-label={t('切换为悬浮字幕')} title={t('切换为悬浮字幕')} onClick={undock}><PictureInPicture2 size={17} /></button>
        : <span className="chat-connection">{app.media.syncing ? t('同步历史中…') : t('已连接 {count} 人', { count: chatPeers })}</span>}
    </div>
    {captions && <DockedCaptions app={app} />}
    <div className="chat-text-panel" hidden={captions}>
    <div ref={log} className="chat-log" role="log" aria-label={t('聊天记录')} onScroll={event => {
      const el = event.currentTarget
      atBottom.current = el.scrollHeight - el.clientHeight - el.scrollTop < 60
    }}>
      <div className="chat-content" ref={content}>
        {!messages.length && <div className="chat-empty"><Radio /><strong>{t('开始房间对话')}</strong><p>{t('发送第一条消息，它会直接传给已连接的成员。')}</p></div>}
        {messages.map(entry => <article className="message" data-self={entry.senderId === app.selfId} key={entry.id}>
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
    </div>
  </section>
}
