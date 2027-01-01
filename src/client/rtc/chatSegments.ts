import { mediaLimit, videoLimit, parseAttachment, type PreparedImage } from './imageFiles'
import type { ChatMessage, ChatSegment, ImagePresentation } from './types'

export const chatLimits = { text: 2000, attachments: 4, attachmentBytes: videoLimit, segments: 9 } as const
export type ComposerSegment = { type: 'text'; text: string } | {
  type: 'image'; presentation: ImagePresentation; image: PreparedImage
}

export function attachments(message: Pick<ChatMessage, 'image' | 'segments'>) {
  return message.image ? [message.image] : (message.segments ?? []).flatMap(segment => segment.type === 'image' ? [segment.image] : [])
}

export function validSegments(segments: readonly (ComposerSegment | ChatSegment)[]) {
  let text = 0
  let images = 0
  let bytes = 0
  for (const segment of segments) {
    if (segment.type === 'text') text += segment.text.length
    else {
      images++
      bytes += segment.image.size
      if (segment.image.size < 1 || segment.image.size > mediaLimit(segment.image.mimeType)) return false
    }
  }
  return segments.length <= chatLimits.segments && text <= chatLimits.text
    && images <= chatLimits.attachments && bytes <= chatLimits.attachmentBytes
}

export function parseRichSegments(value: unknown, messageId: string): ChatSegment[] | undefined {
  if (!Array.isArray(value) || value.length < 1 || value.length > chatLimits.segments) return
  const ids = new Set([messageId])
  const segments: ChatSegment[] = []
  for (const part of value) {
    if (!part || typeof part !== 'object') return
    if (part.type === 'text' && typeof part.text === 'string' && part.text.length) {
      segments.push({ type: 'text', text: part.text })
    } else if (part.type === 'image' && (part.presentation === 'inline' || part.presentation === 'block')) {
      const id: unknown = part.image?.id
      if (typeof id !== 'string' || ids.has(id)) return
      const image = parseAttachment(part.image, id)
      if (!image) return
      ids.add(id)
      segments.push({ type: 'image', presentation: part.presentation, image })
    } else return
  }
  if (ids.size > 1 && validSegments(segments)) return segments
}

export function segmentText(segments: readonly (ComposerSegment | ChatSegment)[]) {
  return segments.map(part => part.type === 'text' ? part.text : '').join('')
}
