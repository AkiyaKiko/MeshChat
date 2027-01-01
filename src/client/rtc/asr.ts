import AsrWorker from './asr.worker?worker';
import helperUrl from './asr.helper?worker&url';
import { logger } from '../state/debug';
import type { AsrEvent } from './asr.worker';
import type { AsrLang, AsrThreads } from './types';
import { asrModels, speechModel, unpackModel, type ModelFile } from './asrModels';
export type AsrStatus = 'idle' | 'starting' | 'downloading' | 'ready' | 'error';

type SpeakerStart = { chunks: Float32Array[]; samples: number; voiced: number; pending: boolean };
type LanguageResult = { lang: string; probability: number };

const CACHE = 'meshchat-tinyasr-v2';
const BASE = '/tinyasr/';

async function gunzip(buf: ArrayBuffer) {
  const head = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  if (head[0] !== 0x1f || head[1] !== 0x8b) return buf;
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

// Fetch a shipped file, preferring the Cache Storage copy on later runs.
async function cachedFetch(path: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const url = new URL(BASE + path, self.location.href).href;
  const cache = 'caches' in self ? await caches.open(CACHE).catch(() => null) : null;
  if (cache) {
    const hit = await cache.match(url).catch(() => undefined);
    if (hit) return hit.arrayBuffer();
  }
  const response = await fetch(url, { signal });
  if (!response.ok || response.headers.get('content-type')?.includes('text/html')) throw new Error(`${path}: asset unavailable`);
  const buf = await response.arrayBuffer();
  if (cache) await cache.put(url, new Response(buf.slice(0))).catch(() => {});
  return buf;
}

function hasVoice(samples: Float32Array) {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return sum / samples.length >= 0.000016;
}

export class AsrEngine {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private models = new Map<ModelFile, Promise<void>>();
  private replies = new Map<string, (value: LanguageResult) => void>();
  private nextProbe = 0;
  private sessions = new Set<string>();
  private starting = new Map<string, SpeakerStart>();
  private broken = false;
  private disposed = false;
  private abort = new AbortController();
  private reportError(text: string) {
    if (this.disposed || this.broken) return;
    this.broken = true;
    this.abort.abort();
    this.worker?.terminate();
    this.worker = null;
    logger.error('webrtc', 'Recognition engine failed');
    this.onStatus('error', text);
  }

  constructor(
    private lang: AsrLang,
    private threads: AsrThreads,
    private onStatus: (status: AsrStatus, detail?: string) => void,
    private onEvents: (id: string, events: AsrEvent[]) => void,
  ) {}

  private ensureWorker(): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('engine disposed'));
    if (this.broken) return Promise.reject(new Error('engine broken'));
    if (this.ready) return this.ready;
    this.onStatus('starting');
    const worker = new AsrWorker();
    this.worker = worker;
    this.ready = new Promise<void>((resolve, reject) => {
      const signal = this.abort.signal;
      const timer = setTimeout(() => fail('engine initialization timed out'), 120000);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
      const fail = (text: string) => {
        clearTimeout(timer);
        this.reportError(text);
        reject(new Error(text));
      };
      worker.onerror = e => { e.preventDefault?.(); fail(String(e.message || 'worker failed')); };
      worker.postMessage({ type: 'ping' });
      worker.onmessage = async ev => {
        const m = ev.data;
        if (m.type === 'pong') {
          // Worker script loaded; hand it the runtime binaries.
          try {
            this.onStatus('downloading');
            const threads = this.threadCount();
            const [vad, para, wasm, mt, lid] = await Promise.all([
              cachedFetch('silero_vad.onnx.gz', signal).then(gunzip),
              cachedFetch('tinypar.tpar.gz', signal).then(gunzip).catch(() => null),
              cachedFetch('tinyasr.wasm', signal),
              threads > 1 ? cachedFetch('tinyasr-mt.wasm', signal).catch(() => null) : Promise.resolve(null),
              this.lang === 'auto' ? unpackModel('tinylid.bin.gz') : Promise.resolve(null),
            ]);
            if (this.disposed) return fail('engine disposed');
            const helper = threads > 1 && mt ? helperUrl : null;
            worker.postMessage({ type: 'init', wasm, vad, para, mt, threads, helper, lid },
              [wasm, vad, ...(para ? [para] : []), ...(mt ? [mt] : []), ...(lid ? [lid] : [])]);
          } catch (err) { fail(err instanceof Error ? err.message : String(err)); }
        } else if (m.type === 'ready') {
          clearTimeout(timer);
          resolve();
        } else if (m.type === 'loaded') {
          this.replies.get('model:' + m.file)?.({ lang: '', probability: 0 });
        } else if (m.type === 'language') {
          this.replies.get('probe:' + m.request)?.(m);
        } else if (m.type === 'events') {
          this.onEvents(m.id, m.ev);
        } else if (m.type === 'error') {
          fail(m.text);
        }
      };
    });
    return this.ready;
  }

  private threadCount() {
    return this.threads === 'multi' && self.crossOriginIsolated && typeof SharedArrayBuffer === 'function'
      ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  }

  private reply(key: string, send: () => void) {
    const signal = this.abort.signal;
    signal.throwIfAborted();
    return new Promise<LanguageResult>((resolve, reject) => {
      const timer = setTimeout(() => { clean(); reject(new Error('Caption worker timed out')); }, 120000);
      const abort = () => { clean(); reject(signal.reason); };
      const clean = () => {
        clearTimeout(timer);
        this.replies.delete(key);
        signal.removeEventListener('abort', abort);
      };
      signal.addEventListener('abort', abort, { once: true });
      this.replies.set(key, value => { clean(); resolve(value); });
      send();
    });
  }

  private ensureModel(file: ModelFile): Promise<void> {
    const pending = this.models.get(file);
    if (pending) return pending;
    const promise = (async () => {
      await this.ensureWorker();
      this.onStatus('downloading', asrModels.find(m => m.file === file)?.label);
      const buf = await unpackModel(file);
      await this.reply('model:' + file, () => this.worker?.postMessage({ type: 'model', file, buf }, [buf]));
      this.onStatus('ready');
    })();
    this.models.set(file, promise);
    return promise;
  }

  /** Boot the worker and preload the language model so the first speaker starts without a wait. */
  async warmup() {
    try {
      if (this.lang === 'auto') await this.ensureWorker();
      else await this.ensureModel(speechModel(this.lang));
      if (!this.disposed && !this.broken) this.onStatus('ready');
    } catch (err) { this.reportError(String(err)); }
  }

  private async start(id: string, buffer: SpeakerStart) {
    await this.ensureWorker();
    if (this.starting.get(id) !== buffer || !this.worker) return;
    const lang = this.lang === 'auto' ? await this.detect(buffer) : this.lang;
    const file = speechModel(lang);
    await this.ensureModel(file);
    if (this.starting.get(id) !== buffer || !this.worker) return;
    this.worker.postMessage({ type: 'start', id, file, lang });
    this.sessions.add(id);
    for (const samples of buffer.chunks) this.sendAudio(id, samples);
    logger.info('webrtc', 'Recognition session started', { id, lang, model: file });
  }

  private async detect(buffer: SpeakerStart): Promise<Exclude<AsrLang, 'auto'>> {
    const samples = new Float32Array(buffer.samples);
    let offset = 0;
    for (const chunk of buffer.chunks) { samples.set(chunk, offset); offset += chunk.length; }
    const request = ++this.nextProbe;
    const { lang, probability } = await this.reply('probe:' + request,
      () => this.worker?.postMessage({ type: 'detect', request, samples }, [samples.buffer]));
    if (probability >= 0.55) {
      if (lang === 'ja' || lang === 'en') return lang;
      if (lang.startsWith('zh')) return 'zh-Hans';
    }
    const locale = document.documentElement.lang;
    return locale.startsWith('ja') ? 'ja' : locale.startsWith('zh') ? 'zh-Hans' : 'en';
  }

  private sendAudio(id: string, samples: Float32Array) {
    this.worker?.postMessage({ type: 'audio', id, x: samples }, [samples.buffer]);
  }

  push(id: string, samples: Float32Array) {
    if (this.disposed || this.broken) return;
    if (this.sessions.has(id)) { this.sendAudio(id, samples); return; }
    let buffer = this.starting.get(id);
    const voiced = hasVoice(samples);
    if (!buffer) {
      if (!voiced) return;
      buffer = { chunks: [], samples: 0, voiced: 0, pending: false };
      this.starting.set(id, buffer);
    }
    // Keep the opening words for replay while the selected model initializes.
    if (buffer.samples < 16_000 * 8) {
      buffer.chunks.push(samples);
      buffer.samples += samples.length;
      if (voiced) buffer.voiced += samples.length;
    }
    if (buffer.pending || (this.lang === 'auto' && buffer.voiced < 24000 && buffer.samples < 48000)) return;
    buffer.pending = true;
    const attempt = buffer;
    void this.start(id, attempt).catch(err => this.reportError(String(err))).finally(() => {
      if (this.starting.get(id) === attempt) this.starting.delete(id);
    });
  }

  stop(id: string) {
    this.starting.delete(id);
    if (!this.sessions.has(id)) return;
    this.worker?.postMessage({ type: 'stop', id });
    this.sessions.delete(id);
  }

  dispose() {
    this.disposed = true;
    this.abort.abort();
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
    this.sessions.clear();
    this.starting.clear();
  }
}
