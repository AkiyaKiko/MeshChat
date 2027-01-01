// tinyasr recognition worker: one Models per downloaded model file, one Session per speaker stream.
// All session logic (streaming pass, Silero VAD, end of turn) lives in the WASM library; this only moves bytes and JSON.
type Word = { text: string; start: number; end: number; join?: boolean };
export type AsrEvent =
  | { type: 'commit'; words: Word[] }
  | { type: 'partial'; open: Word[]; tail: Word[] }
  | { type: 'eou'; p: number }
  | { type: 'replace'; words: Word[] };

type TinyAsrExports = Record<string, unknown> & {
  tinyasr_alloc: (n: number) => number;
  tinyasr_dealloc: (p: number, n: number) => void;
  tinyasr_load: (m: number, ml: number, v: number, vl: number, e: number, el: number) => number;
  tinyasr_set_para: (m: number, p: number, pl: number, e: number, el: number) => void;
  tinyasr_session_new: (m: number, lang: number, clock: number, beam: number, f: number, e: number, el: number) => number;
  tinyasr_session_push: (s: number, p: number, n: number) => number;
  tinyasr_session_finish: (s: number) => number;
  tinyasr_session_free: (s: number) => void;
  tinyasr_clock: () => number;
  tinylid_load: (data: number, length: number) => number;
  tinylid_set_vad: (model: number, data: number, length: number) => number;
  tinylid_detect: (model: number, pcm: number, count: number, candidates: number, output: number, size: number, probability: number) => number;
  tinyasr_web_task?: (task: number, ctx: number, i: number) => void;
  __tls_size?: { value: number };
};
let x: TinyAsrExports | null = null;
function api(): TinyAsrExports {
  if (x === null) throw new Error('tinyasr not initialized');
  return x;
}
let MEM: WebAssembly.Memory;
const models = new Map<string, number>();
let vad: Uint8Array | null = null;
let para: Uint8Array | null = null;
let detector = 0;
const BEAM = 1; // greedy decoding: beam 4 is ~20% slower in wasm

const mem = () => new Uint8Array(MEM.buffer);
function str(p: number) {
  if (!p) return null;
  const m = mem();
  let e = p;
  while (m[e]) e++;
  return new TextDecoder().decode(m.slice(p, e));
}
function put(bytes: Uint8Array) {
  const p = api().tinyasr_alloc(bytes.length);
  mem().set(bytes, p);
  return [p, bytes.length] as const;
}
function cstr(s: string) { return put(new TextEncoder().encode(s + '\0')); }
function free([p, n]: readonly [number, number]) { api().tinyasr_dealloc(p, n); }
function withPcm<T>(a: Float32Array, f: (p: number) => T): T {
  const p = api().tinyasr_alloc(a.length * 4);
  new Float32Array(MEM.buffer, p, a.length).set(a);
  try { return f(p); } finally { api().tinyasr_dealloc(p, a.length * 4); }
}

function loadDetector(model: ArrayBuffer) {
  const bytes = put(new Uint8Array(model));
  const vadBytes = put(vad!);
  try {
    detector = api().tinylid_load(...bytes);
    if (!detector || api().tinylid_set_vad(detector, ...vadBytes) !== 0) throw new Error('could not load language detector');
  } finally { free(vadBytes); free(bytes); }
}

function detect(samples: Float32Array) {
  const candidates = cstr('zh-Hans,en,ja');
  const output = api().tinyasr_alloc(32);
  const probability = api().tinyasr_alloc(4);
  try {
    const found = withPcm(samples, pcm =>
      api().tinylid_detect(detector, pcm, samples.length, candidates[0], output, 32, probability));
    if (found !== 1) return { lang: '', probability: 0 };
    return { lang: str(output) ?? '', probability: new DataView(MEM.buffer).getFloat32(probability, true) };
  } finally {
    free(candidates);
    free([output, 32]);
    free([probability, 4]);
  }
}

async function instantiate(wasm: ArrayBuffer, mt: ArrayBuffer | null, threads: number, helper: string | null) {
  const now = () => performance.now() / 1000;
  if (mt && threads > 1 && self.crossOriginIsolated && typeof SharedArrayBuffer === 'function') {
    const helpers: Worker[] = [];
    try {
      if (!helper) throw new Error('helper worker unavailable');
      const memory = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true });
      const ctl = new Int32Array(new SharedArrayBuffer(64));
      const SPIN = 2000;
      const mod = new WebAssembly.Module(mt);
      let runTask: ((task: number, ctx: number, i: number) => void) | null = null;
      const parallelFor = (n: number, task: number, ctx: number) => {
        ctl[1] = n; ctl[4] = task; ctl[5] = ctx;
        Atomics.store(ctl, 2, 0); Atomics.store(ctl, 3, 0);
        Atomics.add(ctl, 0, 1); Atomics.notify(ctl, 0);
        for (;;) { const i = Atomics.add(ctl, 2, 1); if (i >= n) break; runTask?.(task, ctx, i); }
        for (let k = 0, done; (done = Atomics.load(ctl, 3)) < helpers.length; k++) if (k > SPIN) Atomics.wait(ctl, 3, done, 1);
      };
      const ex = new WebAssembly.Instance(mod, { env: { memory, now, parallel_for: parallelFor } }).exports as unknown as TinyAsrExports;
      runTask = ex.tinyasr_web_task as (task: number, ctx: number, i: number) => void;
      if (!runTask) throw new Error('not a threaded build');
      const STACK = 1 << 20;
      const alloc = ex.tinyasr_alloc;
      await new Promise<void>((resolve, reject) => {
        let up = 0;
        const timeout = setTimeout(() => reject(new Error('helper startup timed out')), 10000);
        for (let k = 1; k < threads; k++) {
          const w = new Worker(helper, { type: 'module' });
          helpers.push(w);
          w.onerror = () => { clearTimeout(timeout); reject(new Error('helper failed')); };
          w.onmessage = () => { if (++up === threads - 1) { clearTimeout(timeout); resolve(); } };
          w.postMessage({ mod, name: 'tinyasr', memory, ctl, top: alloc(STACK) + STACK, tls: alloc(ex.__tls_size?.value ?? 0), spin: SPIN });
        }
      });
      MEM = memory;
      return { ex, threads: threads };
    } catch (err) {
      for (const worker of helpers) worker.terminate();
      console.warn('tinyasr: threaded build unavailable, using one thread', err);
    }
  }
  const ex = new WebAssembly.Instance(new WebAssembly.Module(wasm), { env: { now } }).exports as unknown as TinyAsrExports;
  MEM = ex.memory as unknown as WebAssembly.Memory;
  return { ex, threads: 1 };
}

function load(file: string, buf: ArrayBuffer) {
  if (models.has(file) || !vad) return;
  const a = put(new Uint8Array(buf)), v = put(vad), err = api().tinyasr_alloc(256);
  const m = api().tinyasr_load(a[0], a[1], v[0], v[1], err, 256);
  free(a); free(v);
  const e = str(err);
  api().tinyasr_dealloc(err, 256);
  if (!m) throw new Error(e || 'could not load ' + file);
  if (para) {
    const pb = put(para), pe = api().tinyasr_alloc(256);
    api().tinyasr_set_para(m, pb[0], pb[1], pe, 256);
    free(pb); api().tinyasr_dealloc(pe, 256);
  }
  models.set(file, m);
}

const sessions = new Map<string, number>();
function startSession(id: string, file: string, lang: string) {
  stopSession(id);
  const m = models.get(file);
  if (m === undefined) throw new Error('model not loaded: ' + file);
  const l = cstr(lang), err = api().tinyasr_alloc(512);
  mem()[err] = 0;
  const s = api().tinyasr_session_new(m, l[0], api().tinyasr_clock(), BEAM, 0, err, 512);
  const e = str(err);
  free(l); api().tinyasr_dealloc(err, 512);
  if (!s) throw new Error(e || 'could not start recognition');
  sessions.set(id, s);
}
function stopSession(id: string) {
  const s = sessions.get(id);
  if (s === undefined) return;
  sessions.delete(id);
  api().tinyasr_session_free(s);
}

self.onmessage = async (ev: MessageEvent) => {
  const m = ev.data;
  try {
    if (m.type === 'ping') {
      postMessage({ type: 'pong' });
    } else if (m.type === 'init') {
      vad = new Uint8Array(m.vad);
      para = m.para ? new Uint8Array(m.para) : null;
      const { ex, threads } = await instantiate(m.wasm, m.mt ?? null, m.threads, m.helper);
      x = ex;
      if (m.lid) loadDetector(m.lid);
      postMessage({ type: 'ready', threads });
    } else if (m.type === 'detect') {
      postMessage({ type: 'language', request: m.request, ...detect(m.samples) });
    } else if (m.type === 'model') {
      load(m.file, m.buf);
      postMessage({ type: 'loaded', file: m.file });
    } else if (m.type === 'start') {
      startSession(m.id, m.file, m.lang);
    } else if (m.type === 'audio') {
      const s = sessions.get(m.id);
      if (s !== undefined) {
        const events = JSON.parse(str(withPcm(m.x, p => api().tinyasr_session_push(s, p, m.x.length))) ?? '[]') as AsrEvent[];
        if (events.length) postMessage({ type: 'events', id: m.id, ev: events });
      }
    } else if (m.type === 'stop') {
      const s = sessions.get(m.id);
      if (s !== undefined) {
        const events = JSON.parse(str(api().tinyasr_session_finish(s)) ?? '[]') as AsrEvent[];
        sessions.delete(m.id);
        api().tinyasr_session_free(s);
        if (events.length) postMessage({ type: 'events', id: m.id, ev: events });
      }
      postMessage({ type: 'stopped', id: m.id });
    } else if (m.type === 'dispose') {
      for (const id of [...sessions.keys()]) stopSession(id);
    }
  } catch (err) {
    postMessage({ type: 'error', text: String((err as Error)?.stack ?? err) });
  }
};
