const modules = new WeakMap<AudioContext, Promise<void>>();

export function loadCaptionTap(context: AudioContext) {
  let loading = modules.get(context);
  if (!loading) {
    loading = import('./captionTap.worklet.ts?worker&url')
      .then(({ default: url }) => context.audioWorklet.addModule(url))
      .catch(error => { modules.delete(context); throw error; });
    modules.set(context, loading);
  }
  return loading;
}

export function connectCaptionTap(context: AudioContext, source: AudioNode, onSamples: (samples: Float32Array) => void) {
  const tap = new AudioWorkletNode(context, 'meshchat-caption-tap', { numberOfOutputs: 0 });
  tap.port.onmessage = event => onSamples(event.data as Float32Array);
  source.connect(tap);
  return () => {
    source.disconnect(tap);
    tap.port.close();
    tap.disconnect();
  };
}
