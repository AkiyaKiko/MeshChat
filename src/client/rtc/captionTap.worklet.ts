// Captions tap: resamples one speaker's stream to 16 kHz mono and posts ~40 ms chunks to the main thread.
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean;
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;
declare const sampleRate: number;

class CaptionTapProcessor extends AudioWorkletProcessor {
  private ratio = sampleRate / 16000;
  private t = 0;
  private prev = 0;
  private prevResampled = 0;
  private out = new Float32Array(640);
  private count = 0;
  private smooth = new Float32Array(0);

  process(inputs: Float32Array[][]) {
    const channel = inputs[0]?.[0];
    if (!channel?.length) return true;
    const n = channel.length;
    // 3-tap average then linear interpolation, matching the tinyasr demo's resampler.
    if (this.smooth.length !== n) this.smooth = new Float32Array(n);
    const smooth = this.smooth;
    for (let j = 0; j < n; j++) {
      const a = j > 0 ? channel[j - 1] : this.prev;
      const b = channel[j];
      const d = j + 1 < n ? channel[j + 1] : channel[j];
      smooth[j] = this.ratio >= 2 ? (a + b + d) / 3 : b;
    }
    let t = this.t;
    while (t < n - 1) {
      const k = Math.floor(t), f = t - k;
      const a = k < 0 ? this.prevResampled : smooth[k];
      this.out[this.count++] = a + (smooth[k + 1] - a) * f;
      if (this.count === this.out.length) {
        this.port.postMessage(this.out, [this.out.buffer]);
        this.out = new Float32Array(640);
        this.count = 0;
      }
      t += this.ratio;
    }
    this.t = t - n;
    this.prev = channel[n - 1];
    this.prevResampled = smooth[n - 1];
    return true;
  }
}

registerProcessor('meshchat-caption-tap', CaptionTapProcessor);
