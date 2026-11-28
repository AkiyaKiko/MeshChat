import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Download } from 'lucide-react'
import { useI18n } from '../i18n'
import { logger } from '../state/debug'
import { pushToast } from '../state/toasts'
import { useInstallPrompt, watchServiceWorker } from '../state/pwa'
import { Dialog } from './Dialog'
import { Button } from './ui/Button'

export function PwaControls({ roomActive }: { roomActive: boolean }) {
  const { t } = useI18n()
  const install = useInstallPrompt()
  const [guide, setGuide] = useState(false)
  const [update, setUpdate] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const worker = useRef<ServiceWorker>(null)
  const authorized = useRef(false)
  const found = useEffectEvent((next: ServiceWorker) => {
    if (worker.current === next) return
    worker.current = next
    setWaiting(true)
    logger.info('app', 'Service worker update available')
    pushToast({ type: 'info', key: 'pwa-update', title: t('MeshChat 有新版本。'), duration: 12000,
      action: { label: t('查看更新'), run: () => setUpdate(true) } })
  })
  useEffect(() => watchServiceWorker(next => found(next)), [])
  const reloadIfConfirmed = useEffectEvent(() => {
    if (authorized.current && !roomActive) location.reload()
  })
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    const changed = () => reloadIfConfirmed()
    navigator.serviceWorker.addEventListener('controllerchange', changed)
    return () => navigator.serviceWorker.removeEventListener('controllerchange', changed)
  }, [])
  useEffect(() => {
    if (!updating) return
    const timer = window.setTimeout(() => {
      authorized.current = false
      setUpdating(false)
    }, 12000)
    return () => window.clearTimeout(timer)
  }, [updating])
  return <>
    {waiting && <Button type="button" size="small" variant="ghost" className="install-app"
      aria-label={t('查看更新')} title={t('查看更新')} onClick={() => setUpdate(true)}>
      <Download size={16} /><span>{t('查看更新')}</span>
    </Button>}
    {!install.installed && <Button type="button" size="small" variant="ghost" className="install-app"
      aria-label={t('安装 MeshChat')} title={t('安装 MeshChat')} onClick={async () => {
        if (!await install.install()) setGuide(true)
      }}><Download size={16} /><span>{t('安装 MeshChat')}</span></Button>}
    {guide && <Dialog title={t('安装 MeshChat')} onClose={() => setGuide(false)}>
      <p>{t(install.ios
        ? '在 Safari 中打开分享菜单，选择「添加到主屏幕」，然后点击「添加」。'
        : '打开浏览器菜单，选择「安装应用」或「添加到主屏幕」。部分浏览器可能不提供安装选项。')}</p>
    </Dialog>}
    {update && <Dialog title={t('MeshChat 有新版本。')} onClose={() => { if (!updating) setUpdate(false) }}>
      <div className="form-stack">
        <p>{t(roomActive ? '更新会中断通话。请退出当前房间后再更新。' : '更新后将重新加载 MeshChat。')}</p>
        <div className="form-actions">
          <Button variant="secondary" disabled={updating} onClick={() => setUpdate(false)}>{t('稍后更新')}</Button>
          <Button disabled={roomActive || updating} onClick={() => {
            if (roomActive || !worker.current || authorized.current) return
            authorized.current = true
            setUpdating(true)
            logger.info('app', 'Service worker update confirmed')
            worker.current.postMessage({ type: 'SKIP_WAITING' })
          }}>{t('立即更新')}</Button>
        </div>
      </div>
    </Dialog>}
  </>
}
