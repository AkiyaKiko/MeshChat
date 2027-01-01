// A helper thread of the threaded tinyasr build: the same module on the shared memory, its own stack and
// thread-local storage; runs its share of every parallel step (see parallel_for in asr.worker.ts).
self.onmessage = (ev: MessageEvent) => {
  const w = ev.data;
  const e = new WebAssembly.Instance(w.mod, {
    env: { memory: w.memory, now: () => performance.now() / 1000, parallel_for: () => { throw new Error('nested parallel step'); } },
  }).exports as unknown as {
    __stack_pointer: { value: number };
    __wasm_init_tls: (tls: number) => void;
    [key: string]: unknown;
  };
  e.__stack_pointer.value = w.top;
  e.__wasm_init_tls(w.tls);
  (self as unknown as { postMessage(m: string): void }).postMessage('up');
  const ctl: Int32Array = w.ctl;
  const runTask = e[w.name + '_web_task'] as unknown as (task: number, ctx: number, i: number) => void;
  let seen = 0;
  for (;;) {
    for (let k = 0; Atomics.load(ctl, 0) === seen; k++) if (k > w.spin) Atomics.wait(ctl, 0, seen);
    seen = Atomics.load(ctl, 0);
    const n = ctl[1], task = ctl[4], ctx = ctl[5];
    for (;;) { const i = Atomics.add(ctl, 2, 1); if (i >= n) break; runTask(task, ctx, i); }
    Atomics.add(ctl, 3, 1);
    Atomics.notify(ctl, 3);
  }
};