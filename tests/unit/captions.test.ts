import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AsrEvent } from '../../src/client/rtc/asr.worker'
import { captionState, setCaptionNames, startCaptions, stopCaptions, subscribeCaptions } from '../../src/client/state/captions'

const mock = vi.hoisted(() => ({
  emit: (() => {}) as (id: string, events: AsrEvent[]) => void,
  save: vi.fn<(paragraph: { final: string }) => Promise<void>>(),
}))

vi.mock('../../src/client/rtc/asr', () => ({
  AsrEngine: class {
    constructor(_lang: string, _threads: string, _status: unknown, emit: typeof mock.emit) { mock.emit = emit }
    async warmup() {}
    dispose() {}
    stop() {}
  },
}))

vi.mock('../../src/client/state/captionHistory', () => ({ saveParagraph: mock.save, clearCaptionHistory: vi.fn() }))

const word = (text: string) => ({ text, start: 0, end: 1 })
const partial = (...words: string[]): AsrEvent => ({ type: 'partial', open: [], tail: words.map(word) })
const commit = (...words: string[]): AsrEvent => ({ type: 'commit', words: words.map(word) })
const boundary: AsrEvent = { type: 'eou', p: 0.9 }
const displayed = () => captionState().lines.map(line => line.final + line.partial)

describe('caption paragraph transitions', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    startCaptions('room', 'en', 'single')
    setCaptionNames(new Map([['a', 'Alice'], ['b', 'Bob']]))
  })

  afterEach(async () => {
    stopCaptions()
    await vi.advanceTimersByTimeAsync(0)
    vi.useRealTimers()
    mock.save.mockClear()
  })

  it('keeps the same visible paragraph while a sentence boundary waits for its commit', async () => {
    mock.emit('a', [partial('first', 'sentence')])
    const id = captionState().lines[0].id
    mock.emit('a', [boundary])
    mock.emit('a', [partial(), commit()])
    expect(displayed()).toEqual(['first sentence'])
    expect(mock.save).not.toHaveBeenCalled()

    mock.emit('a', [commit('first', 'sentence.')])
    expect(captionState().lines).toMatchObject([{ id, final: 'first sentence.', partial: '' }])
    await vi.advanceTimersByTimeAsync(0)
    expect(mock.save).toHaveBeenCalledWith(expect.objectContaining({ id, final: 'first sentence.' }))

    mock.emit('a', [partial('next', 'sentence')])
    expect(displayed()).toEqual(['first sentence.', 'next sentence'])
  })

  it('keeps the visible uncommitted suffix through a shorter commit and an idle timeout', () => {
    mock.emit('a', [partial('one', 'two')])
    mock.emit('a', [commit('one')])
    vi.advanceTimersByTime(2500)
    expect(displayed()).toEqual(['one two'])
    mock.emit('a', [boundary, commit('two')])
    expect(captionState().lines).toMatchObject([{ final: 'one two', partial: '' }])
  })

  it('publishes a same-batch boundary and commit together without affecting another speaker', () => {
    mock.emit('a', [partial('Alice', 'speaks')])
    mock.emit('b', [partial('Bob', 'speaks')])
    const snapshots: string[][] = []
    const unsubscribe = subscribeCaptions(() => snapshots.push(displayed()))
    try {
      mock.emit('a', [boundary, partial(), commit('Alice', 'speaks.')])
      expect(snapshots).toEqual([['Alice speaks.', 'Bob speaks']])
    } finally { unsubscribe() }
  })
})
