import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { runInNewContext } from "node:vm";

const rate = 48000;
const quantum = 128;
const expectedDelay = 1408;
const assets = new URL("../../dist/client/assets/", import.meta.url);
const names = readdirSync(assets);
const bundle = names.find(name => /^rnnoise\.worklet-.+\.js$/.test(name) &&
  readFileSync(new URL(name, assets), "utf8").includes("registerProcessor("));
const blob = names.find(name => /^rnnoise-.+\.bin$/.test(name));
assert.ok(bundle && blob, "Build production assets before running this benchmark");
const worklet = readFileSync(new URL(bundle, assets), "utf8");
assert.doesNotMatch(worklet, /\bfetch\s*\(|onnxruntime|deepfilternet3|https?:\/\//i);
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

function render(input, limit = 16) {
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

function readSpeech() {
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

let seed = 54893;
let fan = 0;
let tap = 0;
const noise = i => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  const random = seed / (2 ** 31) - 1;
  fan = 0.975 * fan + 0.025 * random;
  const elapsed = i % (rate / 5);
  if (elapsed === 0) tap = 0.4 + random * 0.1;
  const tick = tap * Math.exp(-elapsed / 96) * (Math.sin(elapsed * 0.26) + random) * 0.3;
  return [fan * 0.36 + 0.026 * Math.sin(i / rate * 377), tick];
};
const rms = signal => Math.sqrt(signal.reduce((energy, value) => energy + value * value, 0) / signal.length);
const peak = signal => signal.reduce((maximum, value) => Math.max(maximum, Math.abs(value)), 0);
const round = value => Number(value.toFixed(3));
const snr = (reference, compared) => 20 * Math.log10(rms(reference) / rms(compared.map((value, i) => value - reference[i])));
const speech = readSpeech();
const fanNoise = new Float32Array(speech.length), keys = new Float32Array(speech.length);
for (let i = 0; i < speech.length; i++) [fanNoise[i], keys[i]] = noise(i);
const rawImpulse = new Float32Array(960);
rawImpulse[256] = 0.25;
const impulse = render(rawImpulse, 0).output;
assert.equal(impulse.findIndex(value => value !== 0), expectedDelay + 256);
assert.equal(impulse[expectedDelay + 256], 0.25);
const gap = new Processor({ processorOptions: { weights } });
const gapBlock = [[new Float32Array(quantum)]];
scope.currentFrame = 0;
assert.equal(gap.process(gapBlock, [[new Float32Array(quantum)]]), true);
scope.currentFrame = 256;
assert.equal(gap.process(gapBlock, [[new Float32Array(quantum)]]), false);
assert.deepEqual(gap.messages, ["ready", "buffer"]);

const mixes = [
  ["speech", speech],
  ["speech + fan", speech.map((value, i) => value + fanNoise[i])],
  ["speech + keys", speech.map((value, i) => value + keys[i])],
  ["background", fanNoise.map((value, i) => value + keys[i])],
  ["silence", new Float32Array(speech.length)],
];
const results = [];
for (const [name, input] of mixes) {
  const { output, renderMs, initMs, p95Ms } = render(input);
  const aligned = output.subarray(expectedDelay, expectedDelay + input.length);
  assert.ok(peak(output) < 1, "worklet clipped");
  if (name === "silence") assert.equal(peak(output), 0);
  const speechCase = name.startsWith("speech");
  let dropouts = 0;
  if (speechCase) {
    for (let i = 0; i < speech.length; i += quantum) {
      const reference = rms(speech.subarray(i, i + quantum));
      if (reference > 0.025 && rms(aligned.subarray(i, i + quantum)) < reference * 0.02) dropouts++;
    }
    assert.equal(dropouts, 0, "worklet dropped voiced blocks");
  }
  results.push({ sample: name, rawRms: round(rms(input)), enhancedRms: round(rms(aligned)),
    enhancedPeak: round(peak(aligned)), dropouts, initMs: round(initMs), renderMs: round(renderMs),
    quantumP95Ms: round(p95Ms),
    ...(speechCase && name !== "speech" ? { rawSnrDb: round(snr(speech, input)), enhancedSnrDb: round(snr(speech, aligned)) } : {}) });
}
assert.ok(results[0].enhancedRms > results[0].rawRms * 0.55, "clean speech was excessively attenuated");
console.log(JSON.stringify({ latencySamples: expectedDelay, latencyMs: round(expectedDelay / rate * 1000), results }, null, 2));
