import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useI18n } from '../i18n'
import { AsrEngine, type AsrStatus } from '../rtc/asr'
import { asrModels, clearModel, downloadModel, modelSnapshot, refreshModels, subscribeModels, type ModelFile } from '../rtc/asrModels'
import { RoomAudio } from '../rtc/audio'
import { emptyTranscript, updateTranscript } from '../rtc/captionText'
import type { MeshSettings } from '../rtc/types'
import { Button } from './ui/Button'
import { clearSavedCaptions } from '../state/captions'

export function CaptionHistorySettings() {
  const { t } = useI18n()
  const [status, setStatus] = useState<'idle' | 'confirm' | 'working' | 'done' | 'error'>('idle')
  return <section className="caption-settings-section">
    <div className="panel-title"><h2>{t('本地字幕记录')}</h2>
      <Button type="button" size="small" variant={status === 'confirm' ? 'danger' : 'secondary'} disabled={status === 'working'}
        onClick={async () => {
          if (status !== 'confirm') { setStatus('confirm'); return }
          setStatus('working')
          try { await clearSavedCaptions(); setStatus('done') }
          catch { setStatus('error') }
        }}>{t(status === 'confirm' ? '确认清除字幕记录' : '清除字幕记录')}</Button>
    </div>
    <p className="form-note" role="status">{t(status === 'done' ? '本地字幕记录已清除。'
      : status === 'error' ? '无法清除本地字幕记录。'
      : status === 'confirm' ? '将清除这个浏览器内所有房间的字幕记录。' : '字幕记录只保存在这个浏览器内。')}</p>
    {status === 'confirm' && <Button type="button" size="small" variant="ghost" onClick={() => setStatus('idle')}>{t('取消')}</Button>}
  </section>
}

const mib = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1) + ' MiB'

export function CaptionModelManager() {
  const { t } = useI18n()
  const models = useSyncExternalStore(subscribeModels, modelSnapshot)
  const [clearError, setClearError] = useState(false)
  const [clearing, setClearing] = useState(false)
  const busy = Object.values(models).some(item => item.phase === 'downloading')
  const stored = asrModels.filter(({ file }) => models[file].stored > 0)
  useEffect(() => {
    void refreshModels().catch(() => {})
  }, [])
  async function remove(files: readonly ModelFile[]) {
    setClearError(false)
    setClearing(true)
    try { for (const file of files) await clearModel(file) }
    catch { setClearError(true) }
    finally { setClearing(false) }
  }
  return <section className="caption-settings-section" aria-label={t('本地语音模型')}>
    <div className="panel-title">
      <h2>{t('本地语音模型')}</h2>
      <Button type="button" size="small" variant="secondary" disabled={busy || clearing || !stored.length}
        onClick={() => void remove(stored.map(({ file }) => file))}>{t('清理全部模型')}</Button>
    </div>
    <ul className="caption-model-list">
      {asrModels.map(model => {
        const { file } = model
        const { stored, received, phase } = models[file]
        const label = model.label === '语言检测' ? t('语言检测') : model.label
        const progress = phase === 'downloading'
        return <li key={file}>
          <div className="caption-model-info">
            <strong>{label}</strong>
            <small role="status">{progress ? t('正在下载 · {size}', { size: mib(received) })
              : stored ? t('已下载 · 本地占用 {size}', { size: mib(stored) })
              : phase === 'error' ? t('模型下载失败')
              : phase === 'uncached' ? t('模型已下载，浏览器未能保存')
              : t('未下载 · 约 {size}', { size: mib(model.expected) })}</small>
            {progress && <progress max={model.expected} value={Math.min(received, model.expected)} aria-label={label} />}
          </div>
          <Button type="button" size="small" variant="secondary" disabled={progress || clearing}
            aria-label={t(stored ? '清理模型：{name}' : '下载模型：{name}', { name: label })}
            onClick={() => stored ? void remove([file]) : void downloadModel(file).catch(() => {})}>
            {t(stored ? '清理' : '下载')}
          </Button>
        </li>
      })}
    </ul>
    {clearError && <p role="alert">{t('清理本地模型失败')}</p>}
  </section>
}

export function CaptionMicrophoneTest({ options }: { options: MeshSettings }) {
  const { t } = useI18n()
  const active = useRef<(() => void) | null>(null)
  const [running, setRunning] = useState(false)
  const [status, setStatus] = useState<AsrStatus>('idle')
  const [micError, setMicError] = useState(false)
  const [transcript, setTranscript] = useState(emptyTranscript)

  useEffect(() => () => active.current?.(), [])

  async function start() {
    if (active.current) return
    let meter: number | undefined
    const audio = new RoomAudio({ ...options, pushToTalk: false }, () => {})
    function cleanup() {
      if (active.current !== cleanup) return
      active.current = null
      clearInterval(meter)
      audio.close()
      engine.dispose()
    }
    const engine = new AsrEngine(options.asrLang, options.asrThreads, next => {
      setStatus(next)
      if (next === 'error') { cleanup(); setRunning(false) }
    }, (_, events) => setTranscript(current => updateTranscript(current, events)))
    active.current = cleanup
    setRunning(true)
    setMicError(false)
    setStatus('starting')
    setTranscript(emptyTranscript)
    try {
      audio.captionSelfId = 'preview'
      await audio.capture()
      if (active.current !== cleanup) return
      if (!audio.ready) throw new Error('Microphone unavailable')
      audio.setCaptionSink((id, samples) => engine.push(id, samples))
      meter = window.setInterval(() => audio.sampleInput(performance.now()), 100)
      void engine.warmup()
    } catch {
      if (active.current === cleanup) {
        cleanup()
        setMicError(true)
        setRunning(false)
      }
    }
  }

  return <section className="caption-settings-section" aria-label={t('字幕测试')}>
    <div className="panel-title">
      <h2>{t('字幕测试')}</h2>
      <Button type="button" size="small" variant="secondary" onClick={() => {
        if (!running) { void start(); return }
        active.current?.()
        setRunning(false)
        setStatus('idle')
      }}>{t(running ? '停止字幕测试' : '开始字幕测试')}</Button>
    </div>
    <p className="form-note">{t('试着对麦克风说话，识别结果会显示在这里。')}</p>
    {micError ? <p role="alert">{t('麦克风不可用，请检查输入设备。')}</p>
      : status === 'error' ? <p role="alert">{t('字幕出错')}</p>
      : <p className="caption-preview">{transcript.final || transcript.partial
        ? <span data-caption-transcript>{transcript.final}<span className="caption-partial">{transcript.partial}</span></span>
        : running && t(status === 'downloading' ? '模型准备中…' : status === 'ready' ? '等待有人说话…' : '启动中…')}</p>}
  </section>
}
