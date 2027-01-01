import type { AsrEvent } from './asr.worker'

type Word = { text: string; join?: boolean }

function appendWords(text: string, words: readonly Word[]) {
  for (const word of words) text += (text && !/\s$/.test(text) && !word.join ? ' ' : '') + word.text
  return text
}

export const emptyTranscript = { final: '', partial: '' }

export function updateTranscript(current: typeof emptyTranscript, events: AsrEvent[], limit = 600) {
  let { final, partial } = current
  for (const event of events) {
    if (event.type === 'partial') {
      const words = [...event.open, ...event.tail]
      const next = appendWords(final, words).slice(final.length)
      if (next.trim()) partial = next
    } else if (event.type !== 'eou') {
      if (!event.words.length) continue
      const next = appendWords(event.type === 'replace' ? '' : final, event.words)
      const visible = final + partial
      partial = event.type === 'commit' && visible.startsWith(next) ? visible.slice(next.length) : ''
      final = next.slice(-limit).trimStart()
    }
  }
  return { final, partial }
}
