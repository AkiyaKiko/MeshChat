import { SoftNoiseGate } from './noiseGate'

declare const sampleRate: number
declare class AudioWorkletProcessor { readonly port: MessagePort }
declare function registerProcessor(name: string, processor: typeof GateProcessor): void

class GateProcessor extends AudioWorkletProcessor {
  private gate = new SoftNoiseGate(sampleRate)
  private frames = 0
  private stopped = false

  constructor() {
    super()
    this.port.onmessage = ({ data }) => {
      if (data.type === 'settings') this.gate.configure(data.mode, data.threshold)
      else if (data.type === 'calibrate') this.gate.calibrate()
      else if (data.type === 'dispose') { this.stopped = true; this.port.close() }
    }
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    if (this.stopped) return false
    const input = inputs[0]?.[0]
    const output = outputs[0]?.[0]
    if (!input?.length || !output?.length) return true
    this.gate.process(input, output)
    this.frames += output.length
    if (this.frames >= sampleRate / 10) {
      this.frames = 0
      this.port.postMessage(this.gate.diagnostics)
    }
    return true
  }
}

registerProcessor('meshchat-noise-gate', GateProcessor)
