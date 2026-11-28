import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Headphones, Mic } from 'lucide-react'
import { useI18n } from '../i18n'
import { RoomAudio } from '../rtc/audio'
import type { AudioDiagnostics, MeshSettings, NoiseGateMode } from '../rtc/types'
import type { MeshChat } from '../state/useMeshChat'
import { logger } from '../state/debug'
import { pushToast } from '../state/toasts'
import { Button } from './ui/Button'

export function MicrophoneTest({ app, options, onDevices, changeGate }: {
  app: MeshChat; options: MeshSettings; onDevices(): void; changeGate(mode: NoiseGateMode, threshold: number): void;
}) {
  const { t } = useI18n()
  const [testing, setTesting] = useState(false)
  const [monitor, setMonitor] = useState(false)
  const [local, setLocal] = useState<{ level: number; audio: AudioDiagnostics }>()
  const [ready, setReady] = useState(false)
  const preview = useRef<RoomAudio | null>(null)
  const mesh = app.mesh
  const settings = useEffectEvent(() => ({ ...options, pushToTalk: false }))
  const failure = useEffectEvent((gate = false) => {
    pushToast({ type: 'warning', title: t(gate ? '噪声门无法启动，已旁路。' : '麦克风不可用，请检查输入设备。') })
  })
  const fallback = useEffectEvent(() => pushToast({ type: 'warning', title: t('增强降噪不可用，详情见音频设置。') }))
  useEffect(() => {
    if (!testing || mesh) return
    let mounted = true
    const roomAudio = new RoomAudio(settings(), () => {}, (reason, details) => {
      logger.warn('audio', 'RNNoise preview fallback', { ...details, reason })
      fallback()
    }, () => failure(true))
    preview.current = roomAudio
    const sample = () => {
      const level = roomAudio.sampleInput(performance.now())
      if (mounted) setLocal({ level, audio: roomAudio.diagnostics })
    }
    const timer = window.setInterval(sample, 100)
    void roomAudio.capture().then(() => {
      if (mounted) { setReady(Boolean(roomAudio.ready)); onDevices() }
    }).catch(() => {
      if (!mounted) return
      failure()
      setMonitor(false)
      setTesting(false)
    })
    return () => {
      mounted = false
      clearInterval(timer)
      preview.current = null
      roomAudio.close()
    }
  }, [testing, mesh, onDevices])
  useEffect(() => {
    void preview.current?.configure({ ...options, pushToTalk: false }).catch(() => failure())
  }, [options])
  useEffect(() => {
    if (!testing || !monitor || (!mesh && !ready)) return
    const audio = mesh ?? preview.current
    if (!audio?.setMonitor(true)) return
    return () => { audio.setMonitor(false) }
  }, [mesh, monitor, ready, testing, app.media.micReady])
  const gate = mesh ? app.media.audio.gate : testing ? local?.audio.gate : undefined
  const level = mesh ? (monitor ? Math.min(1, app.media.audio.rms * 4) : app.media.inputLevel) : local?.level ?? 0
  function stop() { setTesting(false); setReady(false); setMonitor(false); setLocal(undefined) }
  return <div className="form-stack">
    <div className="mic-test">
      <Button type="button" size="small" variant="secondary" onClick={() => { if (testing) stop(); else setTesting(true) }}>
        <Mic size={15} />{t(testing ? '结束测试' : '测试麦克风')}
      </Button>
      <Button type="button" size="small" variant="secondary" aria-pressed={monitor}
        disabled={Boolean(mesh && !app.media.micReady)} onClick={() => { setTesting(true); setMonitor(!monitor) }}>
        <Headphones size={15} />{t(monitor ? '停止监听' : '监听麦克风')}
      </Button>
      <meter aria-label={t('输入音量指示器')} min={0} max={1} value={testing ? level : 0} />
    </div>
    {monitor && <p className="form-note">{t('建议佩戴耳机进行监听，使用扬声器可能产生回声。')}</p>}
    <label>{t('麦克风噪声门')}
      <select aria-label={t('麦克风噪声门')} value={options.noiseGateMode} onChange={e => changeGate(e.target.value as NoiseGateMode, options.noiseGateThresholdDbfs)}>
        <option value="off">{t('关闭')}</option><option value="auto">{t('自动')}</option><option value="manual">{t('手动')}</option>
      </select>
    </label>
    {options.noiseGateMode !== 'off' && <p className="form-note">{t('噪声门降低安静时的麦克风音量。较高的阈值可能压低轻声说话。')}</p>}
    {options.noiseGateMode === 'manual' && <label className="range-row"><span>{t('噪声门阈值')}<small>{options.noiseGateThresholdDbfs} dBFS</small></span>
      <input type="range" min={-60} max={-25} step={1} value={options.noiseGateThresholdDbfs}
        onChange={e => changeGate('manual', Number(e.target.value))} />
    </label>}
    {options.noiseGateMode === 'auto' && <div className="mic-test">
      <Button type="button" variant="secondary" size="small" disabled={!gate || gate.calibrating || Boolean(mesh && app.media.muted && !monitor)}
        onClick={() => (mesh ?? preview.current)?.calibrateGate()}>{t(gate?.calibrating ? '正在校准，请保持安静…' : '校准环境噪声')}</Button>
      <p className="form-note">{t('请保持安静约两秒。')}</p>
    </div>}
    {options.noiseGateMode !== 'off' && gate && <dl className="stat-list">
      <div><dt>{t('输入电平')}</dt><dd>{gate.level.toFixed(1)} dBFS</dd></div>
      <div><dt>{t('噪声门阈值')}</dt><dd>{gate.threshold.toFixed(1)} dBFS</dd></div>
      <div><dt>{t('背景噪声估计')}</dt><dd>{gate.floor === undefined ? '—' : gate.floor.toFixed(1) + ' dBFS'}</dd></div>
      <div><dt>{t('麦克风噪声门')}</dt><dd>{t(gate.open ? '已打开' : '正在衰减')}</dd></div>
    </dl>}
  </div>
}
