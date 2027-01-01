import type { AsrLang } from './types'

export const asrLangNames = {
  auto: '自动检测',
  'zh-Hans': '简体中文',
  'zh-Hant': '繁體中文',
  en: 'English',
  ja: '日本語',
} as const satisfies Record<AsrLang, string>

export const asrModels = [
  { file: 'zh.tzf.gz', label: '中文（简体 / 繁体）', expected: 37_248_441 },
  { file: 'en-ru-uk.tzf.gz', label: 'English', expected: 33_400_935 },
  { file: 'ja.tzf.gz', label: '日本語', expected: 38_764_152 },
  { file: 'tinylid.bin.gz', label: '语言检测', expected: 3_877_996 },
] as const

type Model = typeof asrModels[number]
export type ModelFile = Model['file']
export function speechModel(lang: Exclude<AsrLang, 'auto'>): ModelFile {
  if (lang === 'ja') return 'ja.tzf.gz'
  return lang === 'en' ? 'en-ru-uk.tzf.gz' : 'zh.tzf.gz'
}

type Entry = { stored: number; received: number; phase: 'idle' | 'downloading' | 'error' | 'uncached' }
const emptyEntry: Entry = { stored: 0, received: 0, phase: 'idle' }
let snapshot = Object.fromEntries(asrModels.map(({ file }) => [file, emptyEntry])) as Record<ModelFile, Entry>
const listeners = new Set<() => void>()
const pending = new Map<ModelFile, Promise<Blob>>()
const cacheName = 'meshchat-caption-models-v1'
const key = (file: ModelFile) => new URL('/tinyasr/' + file, location.origin).href
let cacheReady: Promise<Cache | null> | undefined

export function modelSnapshot() { return snapshot }
export function subscribeModels(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function update(file: ModelFile, entry: Entry) {
  snapshot = { ...snapshot, [file]: entry }
  for (const listener of listeners) listener()
}

function storeModel(cache: Cache, file: ModelFile, blob: Blob) {
  return cache.put(key(file), new Response(blob, { headers: { 'Content-Length': String(blob.size) } }))
}

async function openModelCache() {
  const storage = globalThis.caches
  if (!storage) return null
  const cache = await storage.open(cacheName)
  const existing = await storage.keys()
  for (const legacy of ['meshchat-tinyasr-v2', 'meshchat-tinyasr-v1']) {
    if (!existing.includes(legacy)) continue
    const old = await storage.open(legacy)
    for (const { file } of asrModels) {
      const base = key(file)
      const paths = [base, base + '.part0.bin', base + '.part1.bin']
      if (!(await cache.match(base))) {
        const [whole, first, second] = await Promise.all(paths.map(path => old.match(path)))
        if (whole) await storeModel(cache, file, await whole.blob())
        else if (first && second) await storeModel(cache, file, new Blob([await first.blob(), await second.blob()]))
        else if (first || second) {
          await Promise.all(paths.map(path => old.delete(path)))
          continue
        }
      }
      await Promise.all(paths.map(path => old.delete(path)))
    }
  }
  return cache
}

function modelCache() {
  return cacheReady ??= openModelCache().catch(() => null)
}

export async function refreshModels() {
  const cache = await modelCache()
  if (!cache) return
  await Promise.all(asrModels.map(async ({ file }) => {
    if (pending.has(file)) return
    const before = snapshot[file]
    const hit = await cache.match(key(file))
    if (snapshot[file] !== before || pending.has(file)) return
    update(file, { ...emptyEntry, stored: Number(hit?.headers.get('Content-Length')) || 0 })
  }))
}

export async function clearModel(file: ModelFile) {
  if (pending.has(file)) return
  const cache = await modelCache()
  await cache?.delete(key(file))
  update(file, emptyEntry)
}

async function download(file: ModelFile) {
  const cache = await modelCache()
  const hit = await cache?.match(key(file)).catch(() => undefined)
  if (hit) {
    const blob = await hit.blob()
    update(file, { ...emptyEntry, stored: blob.size })
    return blob
  }
  update(file, { ...emptyEntry, phase: 'downloading' })
  let received = 0
  const chunks: BlobPart[] = []
  const paths = !import.meta.env.DEV && file.endsWith('.tzf.gz')
    ? [file + '.part0.bin', file + '.part1.bin'] : [file + '.bin']
  for (const path of paths) {
    const response = await fetch('/tinyasr/' + path, { signal: AbortSignal.timeout(180000) })
    if (!response.ok || !response.body || response.headers.get('content-type')?.includes('text/html')) throw new Error('Caption model unavailable')
    const reader = response.body.getReader()
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        chunks.push(value)
        received += value.byteLength
        if (received - snapshot[file].received >= 128 * 1024) update(file, { ...emptyEntry, phase: 'downloading', received })
      }
    } finally { reader.releaseLock() }
  }
  const blob = new Blob(chunks, { type: 'application/gzip' })
  const header = new Uint8Array(await blob.slice(0, 2).arrayBuffer())
  if (header[0] !== 0x1f || header[1] !== 0x8b) throw new Error('Invalid caption model')
  let stored = 0
  try {
    if (cache) {
      await storeModel(cache, file, blob)
      stored = blob.size
    }
  } catch { /* Recognition can still use the downloaded bytes. */ }
  update(file, { stored, received, phase: stored ? 'idle' : 'uncached' })
  return blob
}

export function downloadModel(file: ModelFile): Promise<Blob> {
  const existing = pending.get(file)
  if (existing) return existing
  const task = download(file).catch(error => {
    update(file, { ...emptyEntry, phase: 'error' })
    throw error
  }).finally(() => pending.delete(file))
  pending.set(file, task)
  return task
}

export async function unpackModel(file: ModelFile) {
  const blob = await downloadModel(file)
  const signature = new Uint8Array(await blob.slice(0, 2).arrayBuffer())
  if (signature[0] !== 0x1f || signature[1] !== 0x8b) return blob.arrayBuffer()
  return new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
}
