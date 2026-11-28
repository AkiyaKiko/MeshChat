import type { AudioProcessingIssue } from './types';

export const RNNOISE_SAMPLE_RATE = 48000;
const ATTENUATION_LIMIT_DB = 16;
const LOAD_TIMEOUT = 15_000;

export class DenoiseError extends Error {
  constructor(readonly reason: AudioProcessingIssue) { super(reason); }
}

let weights: Promise<ArrayBuffer> | undefined;
const modules = new WeakMap<AudioContext, Promise<void>>();

function loadWeights() {
  weights ??= (async () => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), LOAD_TIMEOUT);
    try {
      const { default: modelUrl } = await import('@audio/neural-denoise/rnnoise.bin?url');
      const response = await fetch(modelUrl, { mode: 'same-origin', signal: controller.signal });
      if (!response.ok) throw new Error();
      return await response.arrayBuffer();
    } catch {
      weights = undefined;
      throw new DenoiseError('model');
    } finally {
      window.clearTimeout(timer);
    }
  })();
  return weights;
}

function loadModule(context: AudioContext) {
  let pending = modules.get(context);
  if (!pending) {
    pending = (async () => {
      let timer: number | undefined;
      try {
        const module = async () => {
          const { default: workletUrl } = await import('./rnnoise.worklet.ts?worker&url');
          await context.audioWorklet.addModule(workletUrl);
        };
        await Promise.race([module(), new Promise<never>((_, reject) => {
          timer = window.setTimeout(reject, LOAD_TIMEOUT);
        })]);
      } catch {
        modules.delete(context);
        throw new DenoiseError('worklet');
      } finally {
        window.clearTimeout(timer);
      }
    })();
    modules.set(context, pending);
  }
  return pending;
}

export class DenoiseNode {
  private reason?: AudioProcessingIssue;
  private disposed = false;

  private constructor(readonly node: AudioWorkletNode) {}

  get failureReason() { return this.reason; }
  get healthy() { return !this.reason && !this.disposed; }

  static async create(context: AudioContext, signal: AbortSignal, onFault: (reason: AudioProcessingIssue) => void) {
    if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') throw new DenoiseError('worklet-unsupported');
    if (context.sampleRate !== RNNOISE_SAMPLE_RATE) throw new DenoiseError('sample-rate');
    if (typeof WebAssembly === 'undefined') throw new DenoiseError('wasm');
    const [, model] = await Promise.all([loadModule(context), loadWeights()]);
    if (signal.aborted) throw signal.reason;
    const node = new AudioWorkletNode(context, 'meshchat-rnnoise', {
      numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1],
      processorOptions: { weights: model, limit: ATTENUATION_LIMIT_DB },
    });
    const processor = new DenoiseNode(node);
    try {
      await new Promise<void>((resolve, reject) => {
        let ready = false;
        const cleanup = () => {
          window.clearTimeout(timer);
          signal.removeEventListener('abort', abort);
        };
        const fault = (reason: AudioProcessingIssue) => {
          if (!processor.healthy) return;
          processor.reason = reason;
          cleanup();
          if (ready) onFault(reason);
          else reject(new DenoiseError(reason));
        };
        const abort = () => { cleanup(); reject(signal.reason); };
        const timer = window.setTimeout(() => fault('initialization'), LOAD_TIMEOUT);
        signal.addEventListener('abort', abort, { once: true });
        node.onprocessorerror = () => fault(ready ? 'runtime' : 'initialization');
        node.port.onmessage = event => {
          if (event.data === 'ready' && !ready && processor.healthy) {
            ready = true;
            cleanup();
            resolve();
          } else if (event.data === 'buffer' || event.data === 'output' || event.data === 'wasm') {
            fault(event.data);
          }
        };
      });
      return processor;
    } catch (error) {
      processor.dispose();
      throw error;
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.node.onprocessorerror = null;
    this.node.port.onmessage = null;
    this.node.port.postMessage('dispose');
    this.node.port.close();
    this.node.disconnect();
  }
}
