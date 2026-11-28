import { NeuralDenoise } from '@audio/neural-denoise/worklet';

declare const currentFrame: number;
declare function registerProcessor(name: string, processor: typeof NeuralDenoise): void;

const FRAME = 480;

class MeshchatRnnoise extends NeuralDenoise {
  private stopped = false;
  private quantum?: number;
  private nextFrame?: number;

  constructor(options?: AudioWorkletNodeOptions) {
    super(options);
    if (!this.net.conv2.simd) {
      this.fail('wasm');
      return;
    }
    this.port.onmessage = event => {
      if (event.data === 'dispose') {
        this.stopped = true;
        this.port.close();
      }
    };
    this.port.postMessage('ready');
  }

  private fail(reason: 'wasm' | 'buffer' | 'output') {
    this.stopped = true;
    this.port.postMessage(reason);
    return false;
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    if (this.stopped) return false;
    const output = outputs[0]?.[0];
    // Browsers may render the node before its microphone is attached.
    if (!output?.length || !inputs[0]?.length) {
      this.nextFrame = undefined;
      return true;
    }
    const size = output.length;
    if ((this.quantum !== undefined && this.quantum !== size) ||
      (this.nextFrame !== undefined && currentFrame !== this.nextFrame)) return this.fail('buffer');
    this.quantum = size;
    this.nextFrame = currentFrame + size;
    const channel = this.channel(0, size);
    const available = channel.queued + Math.floor((channel.fill + size) / FRAME) * FRAME;
    if (available < size || available > channel.ring.length) return this.fail('buffer');
    super.process(inputs, outputs);
    for (let i = 0; i < size; i++) {
      if (Number.isFinite(output[i])) continue;
      output.fill(0);
      return this.fail('output');
    }
    return true;
  }
}

registerProcessor('meshchat-rnnoise', MeshchatRnnoise);
