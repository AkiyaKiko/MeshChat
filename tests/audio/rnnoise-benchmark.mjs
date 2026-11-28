import assert from "node:assert/strict";
import { rate, quantum, expectedDelay, render, readSpeech } from "./rnnoise-fixture.mjs";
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
