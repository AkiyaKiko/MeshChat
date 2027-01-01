import { inspectMedia, type PreparedImage } from './imageFiles'

export async function compressVideo(source: PreparedImage, signal: AbortSignal) {
  const video = document.createElement('video')
  const capturable = video as HTMLVideoElement & { captureStream?: () => MediaStream }
  const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
    .find(type => globalThis.MediaRecorder?.isTypeSupported(type))
  if (!mime || !capturable.captureStream) throw new Error('此浏览器无法压缩视频，请选择原文件。')

  const url = URL.createObjectURL(source.blob)
  let stream: MediaStream | undefined
  let recorder: MediaRecorder | undefined
  try {
    const waitFor = (name: string) => new Promise<void>((resolve, reject) => {
      const events = new AbortController()
      const fail = () => { events.abort(); reject(new Error('视频压缩失败，请选择原文件。')) }
      video.addEventListener(name, () => { events.abort(); resolve() }, { once: true, signal: events.signal })
      video.addEventListener('error', fail, { once: true, signal: events.signal })
      signal.addEventListener('abort', fail, { once: true, signal: events.signal })
      if (signal.aborted) fail()
    })
    video.muted = true
    video.playsInline = true
    const loaded = waitFor('loadeddata')
    video.src = url
    await loaded
    stream = capturable.captureStream()
    const duration = video.duration
    const originalRate = Number.isFinite(duration) && duration > 0 ? source.size * 8 / duration : 3_000_000
    const record = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: Math.min(2_000_000, Math.max(120_000, originalRate * 0.65)), audioBitsPerSecond: 80_000 })
    recorder = record
    const chunks: Blob[] = []
    const recorded = new Promise<Blob>((resolve, reject) => {
      record.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
      record.onstop = () => resolve(new Blob(chunks, { type: 'video/webm' }))
      record.onerror = () => reject(new Error('视频压缩失败，请选择原文件。'))
    })
    void recorded.catch(() => {})
    record.start(1000)
    const ended = waitFor('ended')
    void ended.catch(() => {})
    await video.play()
    await Promise.race([ended, recorded.then(() => undefined)])
    if (record.state !== 'inactive') record.stop()
    const blob = await recorded
    signal.throwIfAborted()
    if (!blob.size || blob.size >= source.size) throw new Error('压缩没有减小视频体积，请选择原文件。')
    return await inspectMedia(blob, source.fileName)
  } finally {
    if (recorder && recorder.state !== 'inactive') recorder.stop()
    stream?.getTracks().forEach(track => track.stop())
    video.pause()
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}
