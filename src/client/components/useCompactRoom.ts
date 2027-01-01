import { useSyncExternalStore } from 'react'

const compactRoomQuery = '(max-width: 810px)'

function subscribe(listener: () => void) {
  const query = window.matchMedia(compactRoomQuery)
  query.addEventListener('change', listener)
  return () => query.removeEventListener('change', listener)
}

export function useCompactRoom() {
  return useSyncExternalStore(subscribe, () => window.matchMedia(compactRoomQuery).matches, () => false)
}
