import { useSyncExternalStore } from 'react'

export const settingsTabs = ['audio', 'captions', 'screen', 'network', 'notifications', 'privacy', 'debug'] as const
export type SettingsTab = typeof settingsTabs[number]

export function settingsTab(path: string): SettingsTab | undefined {
  const match = /^\/settings(?:\/([^/]+))?\/?$/.exec(path)
  if (!match) return
  return settingsTabs.find(tab => tab === match[1]) ?? 'audio'
}

export function currentPath() { return location.pathname }

function watchPath(update: () => void) {
  window.addEventListener('popstate', update)
  window.addEventListener('meshchat:navigate', update)
  return () => {
    window.removeEventListener('popstate', update)
    window.removeEventListener('meshchat:navigate', update)
  }
}

export function usePath() { return useSyncExternalStore(watchPath, currentPath) }

export function navigate(path: string, replace = false) {
  if (path === currentPath()) return
  if (replace) history.replaceState(null, '', path)
  else history.pushState(null, '', path)
  window.dispatchEvent(new Event('meshchat:navigate'))
}
