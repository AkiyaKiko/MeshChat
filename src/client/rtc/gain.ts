export function manualGain(value: number) {
  return Number.isFinite(value) ? Math.max(0, Math.min(3, value)) : 1
}

export function automaticGain(rms: number, samples: Float32Array) {
  if (!Number.isFinite(rms) || rms < 0.008) return 1
  let peak = 0
  for (const sample of samples) if (Number.isFinite(sample)) peak = Math.max(peak, Math.abs(sample))
  return Math.min(2, 0.12 / rms, peak ? 0.92 / peak : 2)
}

export function smoothGain(node: GainNode, value: number, time = 0.035) {
  node.gain.setTargetAtTime(value, node.context.currentTime, time)
}
