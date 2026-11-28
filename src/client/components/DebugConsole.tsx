import { useEffect, useRef, useState } from 'react'
import { Bug, X } from 'lucide-react'
import { useStore } from 'zustand'
import { useI18n } from '../i18n'
import { clearDebug, debugEntries, type DebugEntry, type LogLevel, type LogScope } from '../state/debug'
import { pushToast } from '../state/toasts'
import { Button } from './ui/Button'

const levels = ['debug', 'info', 'warn', 'error'] as const
const scopes = ['app', 'room', 'api', 'webrtc', 'audio', 'notifications'] as const
const scopeLabels = { app: '应用', room: '房间', api: 'API', webrtc: 'WebRTC', audio: '音频', notifications: '通知' } as const

export function DebugControls({ enabled }: { enabled: boolean }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  if (!enabled) return null
  return <>
    <Button variant="ghost" size="icon" title={t('调试控制台')} aria-label={t('调试控制台')} aria-expanded={open}
      onClick={() => setOpen(value => !value)}><Bug size={18} /></Button>
    {open && <aside className="debug-panel" aria-label={t('调试控制台')}>
      <header className="dialog-head"><h2>{t('调试控制台')}</h2>
        <Button size="icon" variant="ghost" aria-label={t('关闭弹窗')} onClick={() => setOpen(false)}><X size={18} /></Button></header>
      <DebugConsole />
    </aside>}
  </>
}

function DebugConsole() {
  const { t, language } = useI18n()
  const entries = useStore(debugEntries, value => value.entries)
  const [level, setLevel] = useState<LogLevel | ''>('')
  const [scope, setScope] = useState<LogScope | ''>('')
  const [auto, setAuto] = useState(true)
  const [chosen, setChosen] = useState<Set<number>>(() => new Set())
  const scroll = useRef<HTMLDivElement>(null)
  const filtered = entries.filter(entry => (!level || level === entry.level) && (!scope || scope === entry.scope))
  const selected = entries.filter(entry => chosen.has(entry.id))
  useEffect(() => {
    if (auto && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [auto, entries])
  async function copy(source: DebugEntry[]) {
    try {
      await navigator.clipboard.writeText(source.map(entry => JSON.stringify(entry)).join('\n'))
      pushToast({ type: 'success', title: t('调试日志已复制。') })
    } catch { pushToast({ type: 'error', title: t('无法复制调试日志。') }) }
  }
  return <div className="form-stack debug-console">
    <div className="field-pair">
      <label>{t('日志级别')}<select value={level} onChange={e => setLevel(e.target.value as LogLevel | '')}>
        <option value="">{t('全部')}</option>{levels.map(item => <option key={item}>{item}</option>)}</select></label>
      <label>{t('日志模块')}<select value={scope} onChange={e => setScope(e.target.value as LogScope | '')}>
        <option value="">{t('全部')}</option>{scopes.map(item => <option key={item} value={item}>
          {item === 'api' || item === 'webrtc' ? scopeLabels[item] : t(scopeLabels[item])}</option>)}</select></label>
    </div>
    <div className="debug-actions">
      <Button size="small" variant="secondary" aria-pressed={auto} onClick={() => setAuto(!auto)}>{t(auto ? '暂停自动滚动' : '恢复自动滚动')}</Button>
      <Button size="small" variant="secondary" disabled={!entries.length} onClick={() => void copy(entries)}>{t('复制全部')}</Button>
      <Button size="small" variant="secondary" disabled={!selected.length} onClick={() => void copy(selected)}>{t('复制选中')}</Button>
      <Button size="small" variant="ghost" onClick={() => { clearDebug(); setChosen(new Set()) }}>{t('清空日志')}</Button>
    </div>
    <p className="form-note">{t('{shown} / {total} 条日志', { shown: filtered.length, total: entries.length })}</p>
    <div className="debug-log" ref={scroll} tabIndex={0} aria-label={t('调试控制台')}>
      {filtered.map(entry => <label key={entry.id} className={'debug-entry debug-' + entry.level}>
        <input type="checkbox" checked={chosen.has(entry.id)} onChange={event => {
          const checked = event.target.checked
          setChosen(previous => {
            const next = new Set(entries.filter(row => previous.has(row.id)).map(row => row.id))
            if (checked) next.add(entry.id)
            else next.delete(entry.id)
            return next
          })
        }} />
        <time>{new Date(entry.timestamp).toLocaleTimeString(language)}</time>
        <span>{entry.level} · {entry.scope}</span>
        <span>{entry.message}{entry.details && <code>{JSON.stringify(entry.details)}</code>}</span>
      </label>)}
    </div>
  </div>
}
