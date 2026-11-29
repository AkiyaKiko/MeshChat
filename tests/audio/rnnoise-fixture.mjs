import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { runInNewContext } from "node:vm";

export const rate = 48000;
export const quantum = 128;
export const expectedDelay = 1408;
const assets = new URL("../../dist/client/assets/", import.meta.url);
const names = readdirSync(assets);
const bundle = names.find(name => /^rnnoise\.worklet-.+\.js$/.test(name) &&
  readFileSync(new URL(name, assets), "utf8").includes("registerProcessor("));
const blob = names.find(name => /^rnnoise-.+\.bin$/.test(name));
assert.ok(bundle && blob, "Build production assets before running the RNNoise tests");
const worklet = readFileSync(new URL(bundle, assets), "utf8");
assert.doesNotMatch(worklet, /\bfetch\s*\(|node:fs|__vite-browser-external|onnxruntime|deepfilternet3|https?:\/\//i);
const weights = Uint8Array.from(readFileSync(new URL(blob, assets))).buffer;
assert.equal(weights.byteLength, 3_544_320);
let Processor;
class AudioWorkletProcessor {
  messages = [];
  port = { postMessage: data => this.messages.push(data), close() {} };
}
const scope = { AudioWorkletProcessor, sampleRate: rate, currentFrame: 0,
  registerProcessor(name, type) { assert.equal(name, "meshchat-rnnoise"); Processor = type; } };
runInNewContext(worklet, scope, { filename: bundle });

export function render(input, limit = 16) {
  const started = performance.now();
  const processor = new Processor({ processorOptions: { weights, limit } });
  const initMs = performance.now() - started;
  assert.deepEqual(processor.messages, ["ready"]);
  scope.currentFrame = -512;
  assert.equal(processor.process([[]], [[new Float32Array(quantum)]]), true);
  const frames = Math.ceil((input.length + expectedDelay) / quantum);
  const output = new Float32Array(frames * quantum);
  const block = new Float32Array(quantum);
  const timings = [];
  const channelsIn = [[block]], channelsOut = [[null]];
  for (let i = 0; i < output.length; i += quantum) {
    block.fill(0);
    if (i < input.length) block.set(input.subarray(i, i + quantum));
    channelsOut[0][0] = output.subarray(i, i + quantum);
    scope.currentFrame = i;
    const start = performance.now();
    assert.equal(processor.process(channelsIn, channelsOut), true, "worklet interrupted");
    timings.push(performance.now() - start);
  }
  assert.deepEqual(processor.messages, ["ready"]);
  assert.ok(output.every(Number.isFinite), "worklet emitted NaN or Infinity");
  timings.sort((a, b) => a - b);
  return { output, initMs, p95Ms: timings[Math.floor(timings.length * 0.95)],
    renderMs: timings.reduce((a, b) => a + b, 0) };
}

export function readSpeech() {
  const wav = readFileSync(new URL("speech.wav", import.meta.url));
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  for (let start = 12; start < wav.length;) {
    const chunk = wav.toString("ascii", start, start + 4);
    const bytes = wav.readUInt32LE(start + 4);
    if (chunk === "fmt ") {
      assert.equal(wav.readUInt16LE(start + 8), 1);
      assert.equal(wav.readUInt16LE(start + 10), 1);
      assert.equal(wav.readUInt32LE(start + 12), rate);
      assert.equal(wav.readUInt16LE(start + 22), 16);
    }
    if (chunk === "data") {
      const pcm = Float32Array.from({ length: bytes / 2 }, (_, i) => wav.readInt16LE(start + 8 + i * 2) / 32768);
      const speech = new Float32Array(rate * 4);
      speech.set(pcm, rate / 4);
      speech.set(pcm, rate * 2);
      return speech;
    }
    start += 8 + bytes + (bytes % 2);
  }
  throw new Error("Missing WAV data");
}


export function checkWorkletContract() {
  const impulse = new Float32Array(960);
  impulse[256] = 0.25;
  const delayed = render(impulse, 0).output;
  assert.equal(delayed.findIndex(value => value !== 0), expectedDelay + 256);
  assert.equal(delayed[expectedDelay + 256], 0.25);

  const processor = new Processor({ processorOptions: { weights } });
  const mixedQuantums = [128, 256, 128, 128, 256, 128, 256, 128];
  let frame = 0;
  for (const size of mixedQuantums) {
    scope.currentFrame = frame;
    assert.equal(processor.process([[new Float32Array(size)]], [[new Float32Array(size)]]), true);
    frame += size;
  }
  assert.equal(processor.messages.length, 1, "compatible variable quanta keep the existing ring");
  scope.currentFrame = frame + 128;
  const output = new Float32Array(quantum);
  assert.equal(processor.process([[new Float32Array(quantum)]], [[output]]), true, "a skipped frame is recoverable");
  assert.ok(output.every(value => value === 0), "buffer recovers with silence");
  const recovered = processor.messages[1];
  assert.equal(recovered.type, "recovered");
  assert.equal(recovered.reason, "frame-gap");
  assert.equal(recovered.details.expectedFrame, frame);
  assert.equal(recovered.details.currentFrame, frame + 128);
  scope.currentFrame += quantum;
  processor.channel(0, quantum).queued = -1;
  assert.equal(processor.process([[new Float32Array(quantum)]], [[output]]), false);
  const error = processor.messages[2];
  assert.equal(error.type, "fault");
  assert.equal(error.reason, "buffer");
  assert.equal(error.details.queued, -1);
  assert.equal(error.details.ringLength > 0, true);
}
