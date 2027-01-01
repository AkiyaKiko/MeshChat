import { AsrEngine, type AsrStatus } from '../rtc/asr';
import type { AsrEvent } from '../rtc/asr.worker';
import type { AsrLang, AsrThreads } from '../rtc/types';
import { updateTranscript } from '../rtc/captionText';
import { clearCaptionHistory, saveParagraph, type CaptionParagraph } from './captionHistory';

interface CaptionState {
  status: AsrStatus;
  detail: string;
  lines: CaptionParagraph[];
  revision: number;
}

const initial: CaptionState = { status: 'idle', detail: '', lines: [], revision: 0 };
const listeners = new Set<() => void>();
let state = initial;
let engine: AsrEngine | null = null;
let names = new Map<string, string>();
let runningConfig: { roomId: string; lang: AsrLang; threads: AsrThreads } | null = null;
const drafts = new Map<string, CaptionParagraph>();
const timeouts = new Map<string, ReturnType<typeof setTimeout>>();
const boundaries = new Set<string>();
const completed = new Set<string>();
let writes: Promise<unknown> = Promise.resolve();

function publish(next: CaptionState) {
  state = next;
  for (const listener of listeners) listener();
}

export function subscribeCaptions(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function captionState() { return state; }

function save(line: CaptionParagraph) {
  if (line.final.trim()) writes = writes.then(() => saveParagraph(line)).catch(() => {});
}

function finish(lines: CaptionParagraph[], speaker: string, keepPartial = false) {
  clearTimeout(timeouts.get(speaker));
  timeouts.delete(speaker);
  const line = drafts.get(speaker);
  // End-of-utterance can arrive before the recognizer commits its visible hypothesis.
  if (!line || (!keepPartial && line.partial.trim())) return lines;
  drafts.delete(speaker);
  boundaries.delete(speaker);
  const final = (keepPartial ? line.final + line.partial : line.final).trim();
  if (!final) return lines;
  completed.add(speaker);
  const paragraph = { ...line, final, partial: '' };
  if (keepPartial) save(paragraph);
  return lines.map(entry => entry.id === line.id ? paragraph : entry);
}

export function setCaptionNames(map: Map<string, string>) {
  let lines = state.lines;
  for (const id of names.keys()) if (!map.has(id)) {
    void engine?.stop(id);
    lines = finish(lines, id, true);
    boundaries.delete(id);
  }
  names = map;
  if (lines !== state.lines) publish({ ...state, lines });
}

function applyEvents(speakerId: string, events: AsrEvent[]) {
  const name = names.get(speakerId);
  if (!name || !runningConfig) return;
  let lines = state.lines;
  for (const event of events) {
    if (event.type === 'eou') {
      if (event.p > 0.5 && drafts.has(speakerId)) {
        boundaries.add(speakerId);
        lines = finish(lines, speakerId);
      }
      continue;
    }
    if (event.type === 'replace' && completed.has(speakerId)) continue;
    const previous = drafts.get(speakerId);
    const text = updateTranscript(previous ?? { final: '', partial: '' }, [event], Infinity);
    if (!previous && !text.final.trim() && !text.partial.trim()) continue;
    if (previous && previous.final === text.final && previous.partial === text.partial) continue;
    const line = { ...(previous ?? {
      id: crypto.randomUUID(), roomId: runningConfig.roomId, speakerId, name, createdAt: Date.now(),
    }), ...text };
    drafts.set(speakerId, line);
    lines = previous ? lines.map(entry => entry.id === line.id ? line : entry) : [...lines, line];
    if ((previous?.final ?? '') !== line.final) {
      save(line);
      clearTimeout(timeouts.get(speakerId));
      timeouts.set(speakerId, setTimeout(() => {
        const settled = finish(state.lines, speakerId);
        if (settled !== state.lines) publish({ ...state, lines: settled });
      }, 2200));
    }
    if (boundaries.has(speakerId) || line.final.length >= 360) lines = finish(lines, speakerId);
  }
  if (lines !== state.lines) {
    const liveIds = new Set(Array.from(drafts.values(), draft => draft.id));
    const recent = lines.filter(entry => !liveIds.has(entry.id)).slice(-45);
    publish({ ...state, lines: [...recent, ...drafts.values()] });
  }
}

export function startCaptions(roomId: string, lang: AsrLang, threads: AsrThreads) {
  stopCaptions();
  runningConfig = { roomId, lang, threads };
  engine = new AsrEngine(lang, threads,
    (status, detail) => publish({ ...state, status, detail: detail ?? '' }),
    (id, events) => applyEvents(id, events));
  publish({ ...state, status: 'starting', detail: '', lines: [] });
  void engine.warmup();
}

export function stopCaptions() {
  engine?.dispose();
  engine = null;
  runningConfig = null;
  for (const timer of timeouts.values()) clearTimeout(timer);
  timeouts.clear();
  boundaries.clear();
  for (const line of drafts.values()) save({ ...line, final: (line.final + line.partial).trim(), partial: '' });
  drafts.clear();
  completed.clear();
  if (state.status !== 'idle') publish({ ...initial, revision: state.revision });
}

export async function clearSavedCaptions() {
  const operation = writes.then(clearCaptionHistory);
  writes = operation.catch(() => {});
  for (const timer of timeouts.values()) clearTimeout(timer);
  timeouts.clear();
  boundaries.clear();
  for (const id of names.keys()) completed.add(id);
  drafts.clear();
  publish({ ...state, lines: [] });
  await operation;
  publish({ ...state, revision: state.revision + 1 });
}

export function runningCaptionsConfig() { return runningConfig; }

export function captionPush(id: string, samples: Float32Array) {
  engine?.push(id, samples);
}
