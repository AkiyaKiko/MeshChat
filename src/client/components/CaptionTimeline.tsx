import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { useI18n } from '../i18n'
import { captionPageSize, readCaptionPage, type CaptionParagraph } from '../state/captionHistory'
import { captionState, subscribeCaptions } from '../state/captions'

function merge(previous: CaptionParagraph[], next: CaptionParagraph[]) {
  return [...new Map([...previous, ...next].map(line => [line.id, line])).values()].sort(
    (a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id === b.id ? 0 : 1),
  )
}

function speakerHue(id: string) {
  let hash = 0
  for (const letter of id) hash = (Math.imul(hash, 31) + letter.charCodeAt(0)) | 0
  return [254, 338, 36, 184, 211, 290][Math.abs(hash) % 6]
}

export function CaptionTimeline({ roomId, selfId }: { roomId: string; selfId?: string | null }) {
  const { revision, lines } = useSyncExternalStore(subscribeCaptions, captionState)
  return <Transcript key={roomId + ':' + revision} roomId={roomId} selfId={selfId} live={lines} />
}

function Transcript({ roomId, selfId, live }: { roomId: string; selfId?: string | null; live: CaptionParagraph[] }) {
  const { t, language } = useI18n()
  const [saved, setSaved] = useState<CaptionParagraph[]>([])
  const [more, setMore] = useState(true)
  const [paused, setPaused] = useState(false)
  const [windowSize, setWindowSize] = useState(captionPageSize)
  const scroller = useRef<HTMLDivElement>(null)
  const requested = useRef(false)
  const prepend = useRef<number | null>(null)
  const mounted = useRef(false)
  const combined = merge(saved, live.filter(line => line.roomId === roomId))
  const lines = combined.slice(-windowSize)
  const hasEarlier = more || combined.length > lines.length

  useEffect(() => {
    mounted.current = true
    let current = true
    requested.current = true
    void readCaptionPage(roomId).then(page => {
      if (!current) return
      setSaved(page)
      setMore(page.length === captionPageSize)
    }).catch(() => { if (current) setMore(false) })
      .finally(() => { if (current) requested.current = false })
    return () => { current = mounted.current = false }
  }, [roomId])

  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    if (prepend.current !== null) {
      element.scrollTop += element.scrollHeight - prepend.current
      prepend.current = null
    } else if (!paused) element.scrollTop = element.scrollHeight
  }, [saved, live, paused, windowSize])

  async function loadEarlier() {
    const first = lines[0]
    if (!first || !hasEarlier || requested.current) return
    requested.current = true
    try {
      const page = await readCaptionPage(roomId, first)
      if (!mounted.current) return
      prepend.current = scroller.current?.scrollHeight ?? null
      setSaved(merge(page, lines.filter(line => line.final.trim()).map(line => ({ ...line, partial: '' }))))
      setWindowSize(lines.length + page.length)
      setMore(page.length === captionPageSize)
    } catch { if (mounted.current) setMore(false) }
    finally { requested.current = false }
  }

  return <div className="caption-timeline">
    <div className="caption-lines" ref={scroller} role="log" aria-label={t('字幕记录')} onScroll={event => {
      const element = event.currentTarget
      setPaused(element.scrollHeight - element.scrollTop - element.clientHeight > 44)
      if (element.scrollTop < 42 && element.scrollHeight > element.clientHeight + 44) void loadEarlier()
    }}>
      {hasEarlier && lines.length > 0 && <button className="caption-earlier" onClick={() => void loadEarlier()}>{t('加载较早字幕')}</button>}
      {!lines.length && <p className="caption-empty">{t('等待有人说话…')}</p>}
      {lines.map(line => <article key={line.id} className="caption-line" data-self={line.speakerId === selfId}
        style={{ '--speaker-hue': speakerHue(line.speakerId) } as CSSProperties}>
        <span className="caption-avatar" aria-hidden="true">{Array.from(line.name)[0]}</span>
        <div><div className="caption-speaker"><strong>{line.speakerId === selfId ? t('我') : line.name}</strong>
          <time dateTime={new Date(line.createdAt).toISOString()}>{new Date(line.createdAt).toLocaleTimeString(language)}</time></div>
          <p>{line.final}{line.partial && <span className="caption-partial">{line.partial}</span>}</p>
        </div>
      </article>)}
    </div>
    {paused && <button className="caption-latest" onClick={() => {
      setSaved(current => merge(current, lines.filter(line => line.final.trim())).filter(line => !live.some(item => item.id === line.id)).slice(-captionPageSize))
      setWindowSize(captionPageSize)
      setMore(true)
      setPaused(false)
    }}>{t('回到最新字幕')}</button>}
  </div>
}
