import type { ImageAttachment } from './types'

export const imageLimits = { original: 20_000_000, send: 2_000_000, side: 2560, quality: 0.82 } as const
export const messageIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' } as const
type Mime = ImageAttachment['mimeType']
type Shape = { mimeType: Mime; width: number; height: number }
export type PreparedImage = Omit<ImageAttachment, 'id' | 'digest'> & { blob: Blob }

export function safeImageName(name: string, mime: Mime) {
  const clean = Array.from(name, char => char.charCodeAt(0) < 32 ? '_' : char).join('')
  const stem = clean.replace(/\.[^.]*$/, '').replace(/[<>:"/\\|?*\u007f\u202a-\u202e\u2066-\u2069]/g, '_').trim().slice(0, 100)
  return (stem || 'image') + '.' + extensions[mime]
}

export function parseAttachment(value: unknown, id: string): ImageAttachment | undefined {
  if (!value || typeof value !== 'object') return
  const item = value as ImageAttachment
  if (item.id !== id || id !== id.toLowerCase() || !messageIdPattern.test(id) || typeof item.fileName !== 'string' || item.fileName.length > 160 ||
      !Object.prototype.hasOwnProperty.call(extensions, item.mimeType) || !Number.isInteger(item.size) ||
      item.size < 1 || item.size > imageLimits.send || !Number.isInteger(item.width) || !Number.isInteger(item.height) ||
      item.width < 1 || item.height < 1 || Math.max(item.width, item.height) > imageLimits.side ||
      typeof item.digest !== 'string' || !/^[0-9a-f]{64}$/.test(item.digest)) return
  return { id, fileName: safeImageName(item.fileName, item.mimeType), mimeType: item.mimeType, size: item.size,
    width: item.width, height: item.height, digest: item.digest }
}

function imageHeader(bytes: Uint8Array): Shape | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (offset: number, text: string) => [...text].every((char, i) => bytes[offset + i] === char.charCodeAt(0))
  if (bytes.length >= 24 && bytes[0] === 137 && tag(1, 'PNG\r\n\x1a\n') && view.getUint32(8) === 13 && tag(12, 'IHDR')) {
    return { mimeType: 'image/png', width: view.getUint32(16), height: view.getUint32(20) }
  }
  if (bytes.length >= 13 && (tag(0, 'GIF87a') || tag(0, 'GIF89a'))) {
    return { mimeType: 'image/gif', width: view.getUint16(6, true), height: view.getUint16(8, true) }
  }
  if (bytes.length >= 30 && tag(0, 'RIFF') && tag(8, 'WEBP')) {
    const u24 = (offset: number) => bytes[offset] + (bytes[offset + 1] << 8) + (bytes[offset + 2] << 16)
    if (tag(12, 'VP8X')) return { mimeType: 'image/webp', width: 1 + u24(24), height: 1 + u24(27) }
    if (tag(12, 'VP8L') && bytes[20] === 47) {
      const bits = view.getUint32(21, true)
      return { mimeType: 'image/webp', width: (bits & 16383) + 1, height: ((bits >>> 14) & 16383) + 1 }
    }
    if (tag(12, 'VP8 ') && bytes[23] === 157 && bytes[24] === 1 && bytes[25] === 42) {
      return { mimeType: 'image/webp', width: view.getUint16(26, true) & 16383, height: view.getUint16(28, true) & 16383 }
    }
  }
  if (bytes[0] !== 255 || bytes[1] !== 216) return
  for (let i = 2; i + 8 < bytes.length;) {
    if (bytes[i++] !== 255) return
    while (bytes[i] === 255) i++
    if (i + 7 >= bytes.length) return
    const marker = bytes[i++]
    if (marker === 218 || marker === 217) return
    const size = view.getUint16(i)
    if (size < 2) return
    if (marker >= 192 && marker <= 207 && ![196, 200, 204].includes(marker) && size >= 8) {
      return { mimeType: 'image/jpeg', width: view.getUint16(i + 5), height: view.getUint16(i + 3) }
    }
    i += size
  }
}

async function openImage(blob: Blob) {
  if (typeof createImageBitmap === 'function') {
    try {
      const image = await createImageBitmap(blob)
      return { image, width: image.width, height: image.height, release: () => image.close() }
    } catch { /* A browser may support image elements for a format its bitmap decoder rejects. */ }
  }
  const url = URL.createObjectURL(blob)
  const image = new Image()
  try {
    image.src = url
    await image.decode()
    return { image, width: image.naturalWidth, height: image.naturalHeight, release: () => URL.revokeObjectURL(url) }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}

async function checkedHeader(blob: Blob, maxSide: number, maxPixels: number) {
  const header = imageHeader(new Uint8Array(await blob.slice(0, 1024 * 1024).arrayBuffer()))
  if (!header || (blob.type && blob.type !== header.mimeType) || !header.width || !header.height) {
    throw new Error('请选择有效的 JPEG、PNG、WebP 或 GIF 图片。')
  }
  if (Math.max(header.width, header.height) > maxSide || header.width * header.height > maxPixels) {
    throw new Error('图片像素过多，无法安全处理。')
  }
  return header
}

export async function inspectImage(file: File): Promise<PreparedImage> {
  if (file.size > imageLimits.original) throw new Error('原始图片不能超过 20 MB。')
  const { mimeType } = await checkedHeader(file, 12000, 50_000_000)
  const blob = file.type === mimeType ? file : file.slice(0, file.size, mimeType)
  const decoded = await openImage(blob)
  try {
    return { blob, mimeType, fileName: safeImageName(file.name, mimeType), size: file.size, width: decoded.width, height: decoded.height }
  } finally { decoded.release() }
}

export function needsCompression(image: PreparedImage) {
  return image.size > imageLimits.send || Math.max(image.width, image.height) > imageLimits.side
}

function createCanvas(width: number, height: number) {
  if (typeof OffscreenCanvas === 'function') {
    try {
      const canvas = new OffscreenCanvas(width, height)
      const context = canvas.getContext('2d')
      if (context) return { canvas, context }
    } catch { /* Some browsers expose OffscreenCanvas without a usable 2D context. */ }
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return { canvas, context: canvas.getContext('2d') }
}

export async function compressImage(source: PreparedImage, signal: AbortSignal): Promise<PreparedImage> {
  const decoded = await openImage(source.blob)
  try {
    let scale = Math.min(1, imageLimits.side / Math.max(decoded.width, decoded.height))
    for (let pass = 0; pass < 5; pass++, scale *= 0.75) {
      signal.throwIfAborted()
      const width = Math.max(1, Math.round(decoded.width * scale)), height = Math.max(1, Math.round(decoded.height * scale))
      const { canvas, context } = createCanvas(width, height)
      if (!context) break
      context.drawImage(decoded.image, 0, 0, width, height)
      try {
        for (const quality of [imageLimits.quality, 0.68, 0.52, 0.38]) {
          signal.throwIfAborted()
          const blob = 'convertToBlob' in canvas
            ? await canvas.convertToBlob({ type: 'image/webp', quality })
            : await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', quality))
          signal.throwIfAborted()
          if (blob && (blob.type === 'image/webp' || blob.type === 'image/png') && blob.size > 0 && blob.size <= imageLimits.send) {
            const mimeType = blob.type
            return { blob, mimeType, fileName: safeImageName(source.fileName, mimeType), size: blob.size, width, height }
          }
          // Some browsers encode unsupported WebP requests as PNG. Resize instead of repeating quality.
          if (blob?.type === 'image/png') break
        }
      } finally { canvas.width = canvas.height = 1 }
    }
    throw new Error('无法将图片压缩到 2 MB 以内。')
  } finally { decoded.release() }
}

export async function imageDigest(blob: Blob) {
  if (!crypto.subtle) throw new Error('图片聊天需要 HTTPS 或 localhost。')
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function validateReceivedImage(blob: Blob, image: ImageAttachment) {
  if (blob.size !== image.size || blob.type !== image.mimeType) return false
  try {
    const header = await checkedHeader(blob, imageLimits.side, imageLimits.side ** 2)
    if (header.mimeType !== image.mimeType || await imageDigest(blob) !== image.digest) return false
    const decoded = await openImage(blob)
    try { return decoded.width === image.width && decoded.height === image.height }
    finally { decoded.release() }
  } catch { return false }
}
