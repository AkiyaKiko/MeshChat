import { useCallback, useEffect, useRef, useState } from 'react'
import { createStore } from 'zustand/vanilla'
import { ApiError, type RoomInfo } from './protocol'
import { logger } from './debug'

export type Recent = { id: string; name: string; date: number }
export type RecentStatus = 'checking' | 'active' | 'available' | 'ended' | 'unreachable'
type CheckResult = { status: RecentStatus; name?: string; count?: number }
const key = 'meshchat.recent'

export function parseRecent(value: unknown): Recent[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  return value.filter(item => {
    if (!item || typeof item.id !== 'string' || !/^[\w-]{1,128}$/.test(item.id) || seen.has(item.id)
      || typeof item.name !== 'string' || !Number.isFinite(item.date) || Math.abs(item.date) > 8.64e15) return false
    seen.add(item.id)
    return true
  }).slice(0, 5).map(({ id, name, date }) => ({ id, name, date }))
}

function readRecent() {
  if (typeof window === 'undefined') return []
  try { return parseRecent(JSON.parse(localStorage.getItem(key) ?? '[]')) }
  catch { return [] }
}

export const recentRooms = createStore<{ list: Recent[] }>(() => ({ list: readRecent() }))

function update(next: Recent[]) {
  recentRooms.setState({ list: next })
  try {
    if (next.length) localStorage.setItem(key, JSON.stringify(next))
    else localStorage.removeItem(key)
  } catch { /* A disabled local storage does not prevent room navigation. */ }
}

export function rememberRecent(id: string, name: string) {
  update([{ id, name, date: Date.now() }, ...recentRooms.getState().list.filter(room => room.id !== id)].slice(0, 5))
}

export function removeRecent(id?: string) {
  update(id ? recentRooms.getState().list.filter(room => room.id !== id) : [])
}

export async function checkRecent(id: string, check: (id: string) => Promise<RoomInfo>): Promise<CheckResult> {
  try {
    const room = await check(id)
    return { status: room.memberCount ? 'active' : 'available', name: room.name, count: room.memberCount }
  } catch (error) {
    return { status: error instanceof ApiError && error.status === 404 ? 'ended' : 'unreachable' }
  }
}

type ConnectedRoom = { id: string; name: string; count: number }
export function useRecentStatus(list: Recent[], current: ConnectedRoom | undefined, check: (id: string) => Promise<RoomInfo>) {
  const ids = list.filter(room => room.id !== current?.id).map(room => room.id).join(',')
  const [checks, setChecks] = useState<Record<string, CheckResult>>({})
  const generation = useRef({ currentRequest: 0 })
  const latest = useRef(new Map<string, { time: number; result: CheckResult }>())
  const refresh = useCallback(async (manual = false) => {
    if (!ids) return []
    const sequence = ++generation.current.currentRequest
    const rooms = ids.split(',')
    const known = latest.current
    const pending = rooms.filter(id => manual || Date.now() - (known.get(id)?.time ?? 0) >= 30_000)
    setChecks(Object.fromEntries(rooms.map(id => [id, pending.includes(id) ? { status: 'checking' } : known.get(id)?.result ?? { status: 'checking' }])))
    const results = await Promise.all(pending.map(async id => [id, await checkRecent(id, check)] as const))
    if (generation.current.currentRequest !== sequence) return []
    for (const [id, result] of results) {
      known.set(id, { time: Date.now(), result })
      logger.info('room', 'Recent room checked', { status: result.status, members: result.count })
    }
    setChecks(current => ({ ...current, ...Object.fromEntries(results) }))
    const names = new Map(results.map(([id, result]) => [id, result.name]))
    const original = recentRooms.getState().list
    const next = original.map(item => {
      const name = names.get(item.id)
      return name && name !== item.name ? { ...item, name } : item
    })
    if (next.some((item, i) => item !== original[i])) update(next)
    return results.map(([, result]) => result.status)
  }, [check, ids])
  useEffect(() => {
    const requestState = generation.current
    let active = true
    // Defer the initial request until this view has mounted (including in React Strict Mode).
    const initial = window.setTimeout(() => { if (active) void refresh() }, 0)
    const visible = () => { if (!document.hidden) void refresh() }
    const online = () => { void refresh(true) }
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('online', online)
    return () => {
      active = false
      requestState.currentRequest++
      clearTimeout(initial)
      document.removeEventListener('visibilitychange', visible)
      window.removeEventListener('online', online)
    }
  }, [refresh])
  const get = (id: string): CheckResult => current && id === current.id
    ? { status: current.count ? 'active' : 'available', count: current.count, name: current.name }
    : checks[id] ?? { status: 'checking' }
  return { get, refresh: () => refresh(true) }
}
