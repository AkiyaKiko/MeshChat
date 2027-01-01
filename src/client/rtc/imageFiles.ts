import type { ImageAttachment } from './types'

export const imageLimits = { original: 128_000_000, send: 2_000_000, side: 2560, quality: 0.82 } as const
export const memeLimits = { original: 128_000_000, send: 128_000, side: 128, count: 40, storage: 256_000_000 } as const
export const originalImageLimits = { send: imageLimits.original, side: 12000 } as const
export const videoLimit = 1_024_000_000
export const originalMemeLimits = { send: memeLimits.original, side: 4096 } as const
export const messageIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/webm': 'webm' } as const
type Mime = ImageAttachment['mimeType']
type Shape = { mimeType: Mime; width: number; height: number }
export type PreparedImage = Omit<ImageAttachment, 'id' | 'digest'> & { blob: Blob }
const hasTag = (bytes: Uint8Array, offset: number, text: string) =>
  [...text].every((char, index) => bytes[offset + index] === char.charCodeAt(0))

export const isVideo = (mime: string) => mime === 'video/mp4' || mime === 'video/webm'
export const mediaLimit = (mime: string) => isVideo(mime) ? videoLimit : originalImageLimits.send

async function videoSignature(blob: Blob, mime: string) {
  const bytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer())
  return mime === 'video/mp4' ? hasTag(bytes, 4, 'ftyp')
    : bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3
}

export async function inspectMedia(file: File | Blob, name = (file as File).name ?? 'video'): Promise<PreparedImage> {
  if (!isVideo(file.type)) return inspectImage(file, name)
  if (file.size > videoLimit) throw new Error('视频不能超过 1024 MB。')
  if (!await videoSignature(file, file.type)) throw new Error('请选择有效的 MP4 或 WebM 视频。')
  const mimeType = file.type as 'video/mp4' | 'video/webm'
  return { blob: file, fileName: safeImageName(name, mimeType), mimeType, size: file.size, width: 1, height: 1 }
}

function checkAnimationSize(shape: Shape, frames: number) {
  if (frames < 1 || frames > 1000 || frames * shape.width * shape.height > 128_000_000) {
    throw new Error('图片像素过多，无法安全处理。')
  }
}

export function safeImageName(name: string, mime: Mime) {
  const stem = safeImageLabel(name.replace(/\.[^./\\]*$/, ''))
  return (stem || 'image') + '.' + extensions[mime]
}

export function safeImageLabel(name: string) {
  const leaf = name.split(/[/\\]/).pop() ?? ''
  const clean = Array.from(leaf, char => {
    const code = char.charCodeAt(0)
    return code < 32 || (code >= 127 && code <= 159) ? '_' : char
  }).join('')
  return clean.replace(/[<>:"|?*\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '_').trim().slice(0, 100)
}

export function parseAttachment(value: unknown, id: string): ImageAttachment | undefined {
  if (!value || typeof value !== 'object') return
  const item = value as ImageAttachment
  if (item.id !== id || id !== id.toLowerCase() || !messageIdPattern.test(id) || typeof item.fileName !== 'string' || item.fileName.length > 160 ||
      !Object.prototype.hasOwnProperty.call(extensions, item.mimeType) || !Number.isInteger(item.size) ||
      item.size < 1 || item.size > mediaLimit(item.mimeType) || !Number.isInteger(item.width) || !Number.isInteger(item.height) ||
      item.width < 1 || item.height < 1 || Math.max(item.width, item.height) > originalImageLimits.side ||
      typeof item.digest !== 'string' || !/^[0-9a-f]{64}$/.test(item.digest)) return
  return { id, fileName: safeImageName(item.fileName, item.mimeType), mimeType: item.mimeType, size: item.size,
    width: item.width, height: item.height, digest: item.digest }
}

function imageHeader(bytes: Uint8Array): Shape | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (offset: number, text: string) => hasTag(bytes, offset, text)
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
  const bytes = new Uint8Array(await blob.slice(0, 1024 * 1024).arrayBuffer())
  const header = imageHeader(bytes)
  if (!header || (blob.type && blob.type !== header.mimeType) || !header.width || !header.height) {
    throw new Error('请选择有效的 JPEG、PNG、WebP 或 GIF 图片。')
  }
  if (Math.max(header.width, header.height) > maxSide || header.width * header.height > maxPixels) {
    throw new Error('图片像素过多，无法安全处理。')
  }
  if (header.mimeType === 'image/gif') await checkGifFrames(blob, header)
  if (header.mimeType === 'image/png') await checkPngFrames(blob, bytes, header)
  if (header.mimeType === 'image/webp' && hasTag(bytes, 12, 'VP8X') && (bytes[20] & 2)) await checkWebpFrames(blob, header)
  return header
}

async function checkPngFrames(blob: Blob, prefix: Uint8Array<ArrayBuffer>, shape: Shape) {
  let bytes = prefix, view = new DataView(prefix.buffer)
  let declared = 0, frames = 0
  for (let pos = 8; pos < blob.size;) {
    if (pos + 12 > bytes.length && bytes.length < blob.size) {
      bytes = new Uint8Array(await blob.arrayBuffer())
      view = new DataView(bytes.buffer)
    }
    if (pos + 12 > bytes.length) break
    const length = view.getUint32(pos)
    if (hasTag(bytes, pos + 4, 'IDAT') && !declared) return
    if (pos + length + 12 > blob.size || hasTag(bytes, pos + 4, 'IEND')) break
    if (hasTag(bytes, pos + 4, 'acTL') && length === 8) {
      declared = view.getUint32(pos + 8)
      checkAnimationSize(shape, declared)
    } else if (declared && hasTag(bytes, pos + 4, 'fcTL') && length === 26) {
      if (pos + 28 > bytes.length) {
        bytes = new Uint8Array(await blob.arrayBuffer())
        view = new DataView(bytes.buffer)
      }
      const width = view.getUint32(pos + 12), height = view.getUint32(pos + 16)
      const x = view.getUint32(pos + 20), y = view.getUint32(pos + 24)
      checkAnimationSize(shape, ++frames)
      if (!width || !height || x + width > shape.width || y + height > shape.height) {
        throw new Error('图片像素过多，无法安全处理。')
      }
    }
    pos += length + 12
  }
  if (declared && declared !== frames) throw new Error('请选择有效的 JPEG、PNG、WebP 或 GIF 图片。')
}

async function checkWebpFrames(blob: Blob, shape: Shape) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const view = new DataView(bytes.buffer)
  const u24 = (pos: number) => bytes[pos] + (bytes[pos + 1] << 8) + (bytes[pos + 2] << 16)
  const end = Math.min(bytes.length, view.getUint32(4, true) + 8)
  let frames = 0
  for (let pos = 12; pos + 8 <= end;) {
    const length = view.getUint32(pos + 4, true)
    if (pos + 8 + length > end) break
    if (hasTag(bytes, pos, 'ANMF') && length >= 16) {
      checkAnimationSize(shape, ++frames)
      if (u24(pos + 8) * 2 + 1 + u24(pos + 14) > shape.width || u24(pos + 11) * 2 + 1 + u24(pos + 17) > shape.height) {
        throw new Error('图片像素过多，无法安全处理。')
      }
    }
    pos += 8 + length + (length % 2)
  }
  checkAnimationSize(shape, frames)
}

async function checkGifFrames(blob: Blob, shape: Shape) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const view = new DataView(bytes.buffer)
  let pos = 13 + (bytes[10] & 0x80 ? 3 * (2 << (bytes[10] & 7)) : 0)
  let frames = 0
  while (pos < bytes.length) {
    const marker = bytes[pos++]
    if (marker === 0x3b && frames) return
    if (marker === 0x2c && pos + 9 <= bytes.length) {
      const x = view.getUint16(pos, true), y = view.getUint16(pos + 2, true)
      const w = view.getUint16(pos + 4, true), h = view.getUint16(pos + 6, true)
      const flags = bytes[pos + 8]
      checkAnimationSize(shape, ++frames)
      if (!w || !h || x + w > shape.width || y + h > shape.height) {
        throw new Error('图片像素过多，无法安全处理。')
      }
      pos += 10 + (flags & 0x80 ? 3 * (2 << (flags & 7)) : 0)
    } else if (marker === 0x21) pos++
    else break
    while (pos < bytes.length) {
      const count = bytes[pos++]
      if (!count) break
      pos += count
    }
  }
  throw new Error('请选择有效的 JPEG、PNG、WebP 或 GIF 图片。')
}

export async function inspectImage(file: Blob, name = (file as File).name ?? 'image', meme = false): Promise<PreparedImage> {
  if (file.size > (meme ? memeLimits.original : imageLimits.original)) {
    throw new Error('原始图片不能超过 128 MB。')
  }
  const maxSide = meme ? 4096 : 12000, maxPixels = meme ? 16_000_000 : 50_000_000
  const header = await checkedHeader(file, maxSide, maxPixels)
  const { mimeType } = header
  const blob = file.type === mimeType ? file : file.slice(0, file.size, mimeType)
  const decoded = await openImage(blob)
  try {
    if (!decoded.width || !decoded.height || Math.max(decoded.width, decoded.height) > maxSide || decoded.width * decoded.height > maxPixels) {
      throw new Error('图片像素过多，无法安全处理。')
    }
    return { blob, mimeType, fileName: safeImageName(name, mimeType), size: file.size, width: decoded.width, height: decoded.height }
  } finally { decoded.release() }
}

export function needsCompression(image: PreparedImage, limits: { send: number; side: number } = imageLimits) {
  return image.size > limits.send || Math.max(image.width, image.height) > limits.side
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

export async function compressImage(source: PreparedImage, signal: AbortSignal, meme = false): Promise<PreparedImage> {
  const limits = meme ? memeLimits : imageLimits
  const decoded = await openImage(source.blob)
  try {
    let scale = Math.min(1, limits.side / Math.max(decoded.width, decoded.height))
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
          if (blob && (blob.type === 'image/webp' || blob.type === 'image/png') && blob.size > 0 && blob.size <= limits.send) {
            const mimeType = blob.type
            const shape = await checkedHeader(blob, limits.side, limits.side ** 2)
            if (shape.width !== width || shape.height !== height) break
            return { blob, mimeType, fileName: safeImageName(source.fileName, mimeType), size: blob.size, width, height }
          }
          // Some browsers encode unsupported WebP requests as PNG. Resize instead of repeating quality.
          if (blob?.type === 'image/png') break
        }
      } finally { canvas.width = canvas.height = 1 }
    }
    throw new Error(meme ? '无法将 Meme 压缩到 128 KB 以内。' : '无法将图片压缩到 2 MB 以内。')
  } finally { decoded.release() }
}

export async function imageDigest(blob: Blob) {
  if (!crypto.subtle) throw new Error('图片聊天需要 HTTPS 或 localhost。')
  const block = 8 * 1024 * 1024
  let content: ArrayBuffer
  if (blob.size <= 16_000_000) content = await blob.arrayBuffer()
  else {
    const hashes = new Uint8Array(Math.ceil(blob.size / block) * 32)
    for (let offset = 0; offset < blob.size; offset += block) {
      const hash = await crypto.subtle.digest('SHA-256', await blob.slice(offset, offset + block).arrayBuffer())
      hashes.set(new Uint8Array(hash), offset / block * 32)
    }
    content = hashes.buffer
  }
  const digest = await crypto.subtle.digest('SHA-256', content)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function validateReceivedImage(blob: Blob, image: ImageAttachment, verifyDigest = true) {
  if (blob.size !== image.size || blob.type !== image.mimeType) return false
  try {
    if (isVideo(image.mimeType)) return await videoSignature(blob, image.mimeType) && (!verifyDigest || await imageDigest(blob) === image.digest)
    const header = await checkedHeader(blob, originalImageLimits.side, 50_000_000)
    if (header.mimeType !== image.mimeType || (verifyDigest && await imageDigest(blob) !== image.digest)) return false
    const decoded = await openImage(blob)
    try { return decoded.width === image.width && decoded.height === image.height }
    finally { decoded.release() }
  } catch { return false }
}
