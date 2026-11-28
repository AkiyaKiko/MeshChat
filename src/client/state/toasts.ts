import { createStore } from 'zustand/vanilla'
import { logger } from './debug'

export type ToastType = 'success' | 'info' | 'warning' | 'error'
type ToastInput = {
  type: ToastType; title: string; description?: string; key?: string; duration?: number;
  action?: { label: string; run(): void };
  message?: { roomId: string; open(): void };
}
export type Toast = ToastInput & { id: number }
export const toasts = createStore<{ items: Toast[] }>(() => ({ items: [] }))
const defaults = { success: 3000, info: 3000, warning: 5000, error: 5000 }
const timers = new Map<number, { remaining: number; started: number; timer?: ReturnType<typeof setTimeout>; paused: Set<string> }>()
let sequence = 0

export function dismissToast(id: number) {
  const timer = timers.get(id)
  if (!timer) return
  clearTimeout(timer.timer)
  timers.delete(id)
  toasts.setState(({ items }) => ({ items: items.filter(item => item.id !== id) }))
  logger.debug('notifications', 'Toast dismissed')
}

function startTimer(id: number, state: NonNullable<ReturnType<typeof timers.get>>) {
  state.started = Date.now()
  state.timer = setTimeout(() => dismissToast(id), state.remaining)
}

export function pushToast(input: ToastInput) {
  const items = toasts.getState().items
  const key = input.key ?? (input.type === 'error' ? input.title : undefined)
  const duplicate = key && items.find(item => item.key === key)
  if (duplicate) return duplicate.id
  if (items.length >= 5) dismissToast(items[0].id)
  const id = ++sequence
  const state = { remaining: input.duration ?? defaults[input.type], started: 0, paused: new Set<string>() }
  timers.set(id, state)
  startTimer(id, state)
  toasts.setState(({ items }) => ({ items: [...items, { ...input, key, id }] }))
  logger.debug('notifications', 'Toast shown', { type: input.type })
  return id
}

export function pauseToast(id: number, reason: string, paused: boolean) {
  const state = timers.get(id)
  if (!state) return
  if (paused) {
    if (!state.paused.size) {
      clearTimeout(state.timer)
      state.remaining = Math.max(0, state.remaining - (Date.now() - state.started))
    }
    state.paused.add(reason)
  } else if (state.paused.delete(reason) && !state.paused.size) startTimer(id, state)
}
