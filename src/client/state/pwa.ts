import { useEffect, useState, useSyncExternalStore } from 'react'
import { logger } from './debug'

type InstallPrompt = Event & {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function subscribeToNetwork(update: () => void) {
  window.addEventListener('online', update)
  window.addEventListener('offline', update)
  return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update) }
}

export function useOnline() { return useSyncExternalStore(subscribeToNetwork, () => navigator.onLine) }

export function useInstallPrompt() {
  const standalone = () => matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  const [installed, setInstalled] = useState(standalone)
  const [pending, setPending] = useState<InstallPrompt>()
  useEffect(() => {
    const display = matchMedia('(display-mode: standalone)')
    const onDisplay = () => setInstalled(standalone())
    const remember = (event: Event) => { event.preventDefault(); setPending(event as InstallPrompt) }
    const done = () => { setPending(undefined); setInstalled(true); logger.info('app', 'PWA installed') }
    window.addEventListener('beforeinstallprompt', remember)
    window.addEventListener('appinstalled', done)
    display.addEventListener('change', onDisplay)
    return () => {
      window.removeEventListener('beforeinstallprompt', remember)
      window.removeEventListener('appinstalled', done)
      display.removeEventListener('change', onDisplay)
    }
  }, [])
  async function install() {
    if (!pending) return false
    setPending(undefined)
    try {
      await pending.prompt()
      const { outcome } = await pending.userChoice
      if (outcome === 'accepted') setInstalled(true)
      logger.info('app', 'Native installation prompt completed')
      return true
    } catch { return false }
  }
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  return { installed, ios, install }
}

export function watchServiceWorker(available: (worker: ServiceWorker) => void) {
  if (import.meta.env.DEV || !('serviceWorker' in navigator)) return () => {}
  let live = true
  let registration: ServiceWorkerRegistration | undefined
  let installing: ServiceWorker | null | undefined
  function inspect() {
    if (live && navigator.serviceWorker.controller && registration?.waiting) available(registration.waiting)
  }
  function watch() {
    installing?.removeEventListener('statechange', inspect)
    installing = registration?.installing
    installing?.addEventListener('statechange', inspect)
  }
  void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then(result => {
    if (!live) return
    registration = result
    registration.addEventListener('updatefound', watch)
    watch()
    inspect()
    logger.info('app', 'Service worker registered')
  }).catch(() => logger.warn('app', 'Service worker registration failed'))
  return () => {
    live = false
    registration?.removeEventListener('updatefound', watch)
    installing?.removeEventListener('statechange', inspect)
  }
}
