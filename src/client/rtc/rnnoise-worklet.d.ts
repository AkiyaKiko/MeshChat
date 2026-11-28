declare module '@audio/neural-denoise/worklet' {
  export class NeuralDenoise {
    constructor(options?: AudioWorkletNodeOptions);
    readonly port: MessagePort;
    readonly net: { conv2: { simd?: unknown } };
    readonly chans: ({ queued: number; fill: number; ring: Float32Array; read: number } | undefined)[];
    channel(index: number, quantum: number): NonNullable<NeuralDenoise['chans'][number]>;
    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
  }
}
