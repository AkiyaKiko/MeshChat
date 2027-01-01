import { create } from 'zustand'
import { imageDigest, memeLimits, needsCompression, originalMemeLimits, safeImageLabel, type PreparedImage } from '../rtc/imageFiles'

export type CustomEmoji = PreparedImage & { id: string; name: string; digest: string; createdAt: number }
export type EmojiChoice = { type: 'unicode'; emoji: string } | { type: 'custom'; customEmojiId: string }
export type RecentEmoji = EmojiChoice & { usageCount: number; lastUsedAt: number }
const recentKey = 'meshchat.recentEmoji.v1'
const storeName = 'memes'

export function emojiKey(item: EmojiChoice) {
  return item.type === 'unicode' ? 'u:' + item.emoji : 'c:' + item.customEmojiId
}

export function orderRecent(items: readonly RecentEmoji[]) {
  return [...items].sort((a, b) => b.usageCount - a.usageCount || b.lastUsedAt - a.lastUsedAt)
}

function readRecent(): RecentEmoji[] {
  if (typeof window === 'undefined') return []
  try {
    const data: unknown = JSON.parse(localStorage.getItem(recentKey) ?? '[]')
    if (!Array.isArray(data)) return []
    const records = new Map<string, RecentEmoji>()
    for (const item of data.slice(0, 200)) {
      if (!item || typeof item !== 'object' || !Number.isSafeInteger(item.usageCount) || item.usageCount < 1 ||
        !Number.isFinite(item.lastUsedAt)) continue
      const { usageCount, lastUsedAt } = item
      const entry: RecentEmoji | undefined = item.type === 'unicode' && typeof item.emoji === 'string' && item.emoji.length <= 20
        ? { type: 'unicode', emoji: item.emoji, usageCount, lastUsedAt }
        : item.type === 'custom' && typeof item.customEmojiId === 'string' && item.customEmojiId.length <= 36
          ? { type: 'custom', customEmojiId: item.customEmojiId, usageCount, lastUsedAt }
          : undefined
      if (entry) records.set(emojiKey(entry), entry)
    }
    return orderRecent([...records.values()])
  } catch { return [] }
}

function keepRecent(recent: RecentEmoji[]) {
  try { localStorage.setItem(recentKey, JSON.stringify(recent)) } catch { /* Recents remain usable until the page closes. */ }
  useEmojiLibrary.setState({ recent })
}

export const useEmojiLibrary = create<{ items: CustomEmoji[]; recent: RecentEmoji[] }>(() => ({ items: [], recent: readRecent() }))

export function noteEmoji(choice: EmojiChoice) {
  const recent = useEmojiLibrary.getState().recent
  const key = emojiKey(choice)
  const previous = recent.find(item => emojiKey(item) === key)
  keepRecent(orderRecent([{ ...choice, usageCount: Math.min(Number.MAX_SAFE_INTEGER, (previous?.usageCount ?? 0) + 1), lastUsedAt: Date.now() },
    ...recent.filter(item => emojiKey(item) !== key)]).slice(0, 200))
}

function openLibrary() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('meshchat.emoji', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: 'id' }).createIndex('digest', 'digest', { unique: true })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore, done: (result: T) => void) => void) {
  const db = await openLibrary()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(storeName, mode)
      let result: T
      tx.oncomplete = () => resolve(result)
      tx.onabort = () => reject(tx.error ?? new Error('无法访问本地 Meme 库。'))
      run(tx.objectStore(storeName), value => { result = value })
    })
  } finally { db.close() }
}

export async function refreshEmojis() {
  const items = await transaction<CustomEmoji[]>('readonly', (store, done) => {
    const request = store.getAll()
    request.onsuccess = () => done(request.result)
  })
  items.sort((a, b) => b.createdAt - a.createdAt)
  useEmojiLibrary.setState({ items })
  const ids = new Set(items.map(item => item.id))
  const recent = useEmojiLibrary.getState().recent
  const valid = recent.filter(item => item.type === 'unicode' || ids.has(item.customEmojiId))
  if (valid.length !== recent.length) keepRecent(valid)
  return items
}

export function memeCapacity(items: readonly Pick<CustomEmoji, 'size'>[], incomingSize = 1) {
  if (items.length >= memeLimits.count) return '自定义 Meme 已达 40 个，请先删除一个。'
  if (items.reduce((bytes, item) => bytes + item.size, incomingSize) > memeLimits.storage) return '本地 Meme 已达 256 MB，请先删除部分图片。'
}

export async function saveMeme(image: PreparedImage, name: string, signal?: AbortSignal) {
  if (needsCompression(image, originalMemeLimits) || image.blob.size !== image.size || image.blob.type !== image.mimeType) {
    throw new Error('原始 Meme 不能超过 128 MB 或 4096 像素。')
  }
  const digest = await imageDigest(image.blob)
  signal?.throwIfAborted()
  const meme = { ...image, id: crypto.randomUUID(), name: safeImageLabel(name) || image.fileName, digest, createdAt: Date.now() }
  const result = await transaction<{ item: CustomEmoji; duplicate: boolean } | { error: string }>('readwrite', (store, done) => {
    const request = store.getAll()
    request.onsuccess = () => {
      if (signal?.aborted) { done({ error: '无法访问本地 Meme 库。' }); return }
      const items: CustomEmoji[] = request.result
      const existing = items.find(item => item.digest === digest)
      if (existing) { done({ item: existing, duplicate: true }); return }
      const limit = memeCapacity(items, image.size)
      if (limit) { done({ error: limit }); return }
      store.add(meme)
      done({ item: meme, duplicate: false })
    }
  })
  if ('error' in result) throw new Error(result.error)
  await refreshEmojis()
  if (!result.duplicate) noteEmoji({ type: 'custom', customEmojiId: result.item.id })
  return result
}

export async function renameMeme(id: string, name: string) {
  await transaction<void>('readwrite', (store, done) => {
    const request = store.get(id)
    request.onsuccess = () => {
      const item: CustomEmoji | undefined = request.result
      if (item) store.put({ ...item, name: safeImageLabel(name) || item.fileName })
      done()
    }
  })
  await refreshEmojis()
}

export async function deleteMeme(id: string) {
  await transaction<void>('readwrite', (store, done) => { store.delete(id); done() })
  await refreshEmojis()
}
