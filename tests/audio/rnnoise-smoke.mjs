import assert from "node:assert/strict";
import { checkWorkletContract, expectedDelay, rate, readSpeech, render } from "./rnnoise-fixture.mjs";

checkWorkletContract();
assert.ok(render(new Float32Array(rate / 20)).output.every(value => value === 0));
const speech = readSpeech();
const firstSecond = speech.subarray(0, rate);
const { output } = render(firstSecond);
const aligned = output.subarray(expectedDelay, expectedDelay + firstSecond.length);
assert.ok(aligned.some(value => Math.abs(value) > 0.02), "speech has no usable output");
assert.ok(aligned.every(value => Math.abs(value) < 1), "speech is clipped");
console.log("RNNoise Smoke: valid model and worklet, clean silence and speech, recoverable render gap, " +
  expectedDelay + " samples of latency.");
