import { NeuralDenoise } from '@audio/neural-denoise/worklet';

declare const currentFrame: number;
declare function registerProcessor(name: string, processor: typeof NeuralDenoise): void;

const FRAME = 480;
type BufferIssue = 'frame-gap' | 'quantum-change' | 'underrun' | 'invalid-state';
type Channel = ReturnType<NeuralDenoise['channel']>;

function valid(channel: Channel) {
  return Number.isInteger(channel.fill) && channel.fill >= 0 && channel.fill < FRAME &&
    Number.isInteger(channel.queued) && channel.queued >= 0 && channel.queued <= channel.ring.length &&
    Number.isInteger(channel.read) && channel.read >= 0 && channel.read < channel.ring.length;
}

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

  private fail(reason: 'wasm' | 'buffer' | 'output', details?: object) {
    this.stopped = true;
    this.port.postMessage({ type: 'fault', reason, details });
    return false;
  }

  private details(quantum: number, channel: Channel, available: number) {
    return { currentFrame, expectedFrame: this.nextFrame, quantum, fill: channel.fill,
      queued: channel.queued, ringLength: channel.ring.length, available };
  }

  private reset(quantum: number, reason: BufferIssue, channel: Channel, available: number) {
    this.port.postMessage({ type: 'recovered', reason, details: this.details(quantum, channel, available) });
    // The upstream implementation primes a fresh ring for the next render size.
    this.chans[0] = undefined;
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    if (this.stopped) return false;
    const output = outputs[0]?.[0];
    const input = inputs[0]?.[0];
    if (!output?.length || !input?.length) {
      // Idle or briefly disconnected. Discard old microphone samples and re-prime on reconnect.
      if (this.nextFrame !== undefined) this.chans[0] = undefined;
      this.nextFrame = this.quantum = undefined;
      return true;
    }
    const size = output.length;
    let channel = this.channel(0, size);
    let available = channel.queued + Math.floor((channel.fill + size) / FRAME) * FRAME;
    if (input.length !== size || !valid(channel)) return this.fail('buffer', { ...this.details(size, channel, available), bufferState: 'invalid-state' });
    const change = this.quantum !== undefined && this.quantum !== size;
    const gap = this.nextFrame !== undefined && currentFrame !== this.nextFrame;
    if (gap || available < size || available > channel.ring.length || (change && size > channel.ring.length - FRAME)) {
      this.reset(size, gap ? 'frame-gap' : change ? 'quantum-change' : 'underrun', channel, available);
      channel = this.channel(0, size);
      available = channel.queued + Math.floor((channel.fill + size) / FRAME) * FRAME;
      if (!valid(channel) || available < size || available > channel.ring.length) return this.fail('buffer', this.details(size, channel, available));
    }
    this.quantum = size;
    this.nextFrame = currentFrame + size;
    super.process(inputs, outputs);
    for (let i = 0; i < size; i++) {
      if (Number.isFinite(output[i])) continue;
      output.fill(0);
      return this.fail('output', this.details(size, channel, available));
    }
    return true;
  }
}

registerProcessor('meshchat-rnnoise', MeshchatRnnoise);
