declare module '@audio/neural-denoise/worklet' {
  export class NeuralDenoise {
    constructor(options?: AudioWorkletNodeOptions);
    readonly port: MessagePort;
    readonly net: { conv2: { simd?: unknown } };
    channel(index: number, quantum: number): { queued: number; fill: number; ring: Float32Array };
    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
  }
}
