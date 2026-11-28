import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, ImagePlus } from 'lucide-react'
import { useI18n } from '../i18n'
import { compressImage, imageLimits, inspectImage, needsCompression, type PreparedImage } from '../rtc/imageFiles'
import type { ChatMessage } from '../rtc/types'
import { pushToast } from '../state/toasts'
import { Button } from './ui/Button'
import { Dialog } from './Dialog'

function useFileSize(bytes: number) {
  const { language } = useI18n()
  const mb = bytes >= 100_000
  return new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format(bytes / (mb ? 1_000_000 : 1000)) + (mb ? ' MB' : ' KB')
}

function BlobImage({ blob, alt, width, height }: { blob: Blob; alt: string; width: number; height: number }) {
  const ref = useRef<HTMLImageElement>(null)
  useEffect(() => {
    const image = ref.current
    if (!image) return
    const url = URL.createObjectURL(blob)
    image.src = url
    return () => { image.removeAttribute('src'); URL.revokeObjectURL(url) }
  }, [blob])
  return <img ref={ref} alt={alt} width={width} height={height} />
}

function SaveImage({ blob, name }: { blob: Blob; name: string }) {
  const { t } = useI18n()
  const ref = useRef<HTMLAnchorElement>(null)
  useEffect(() => {
    const link = ref.current
    if (!link) return
    const url = URL.createObjectURL(blob)
    link.href = url
    return () => { link.removeAttribute('href'); URL.revokeObjectURL(url) }
  }, [blob])
  return <a className="button btn-secondary" ref={ref} download={name}><Download size={16} />{t('保存图片')}</a>
}

export function ChatImage({ entry, blob }: { entry: ChatMessage; blob?: Blob }) {
  const { t } = useI18n()
  const [expanded, setExpanded] = useState(false)
  if (expanded && !blob) setExpanded(false)
  const image = entry.image!
  const size = useFileSize(image.size)
  const status = entry.imageTransfer
  const stateNames = { sending: '图片发送中', receiving: '图片接收中', failed: '图片传输失败', unavailable: '图片暂不可用' } as const
  const issues = { closed: '文件通道已关闭。', timeout: '图片传输超时。', invalid: '图片校验失败或文件已从缓存移除。', busy: '文件传输队列已满。' } as const
  const alt = t('来自 {name} 的图片', { name: entry.username })
  return <figure className="chat-image">
    {blob && <button type="button" aria-label={t('预览图片：{name}', { name: image.fileName })} onClick={() => setExpanded(true)}>
      <BlobImage blob={blob} alt={alt} width={image.width} height={image.height} />
    </button>}
    <figcaption><span>{image.fileName}</span><span>{size}</span></figcaption>
    {status && <p className={'image-transfer image-' + status.state}>
      {t(stateNames[status.state])}{status.issue && <> · {t(issues[status.issue])}</>}
      {status.progress !== undefined && <progress max={1} value={status.progress} aria-label={t(stateNames[status.state])} />}
    </p>}
    {expanded && blob && createPortal(<Dialog title={t('图片预览')} onClose={() => setExpanded(false)} wide>
      <div className="image-lightbox form-stack">
        <BlobImage blob={blob} alt={alt} width={image.width} height={image.height} />
        <div className="form-actions"><SaveImage blob={blob} name={image.fileName} /></div>
      </div>
    </Dialog>, document.body)}
  </figure>
}

export function ImageComposer({ disabled, send }: { disabled: boolean; send(image: PreparedImage, signal: AbortSignal): Promise<void> }) {
  const { t, message } = useI18n()
  const picker = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | null>(null)
  const [image, setImage] = useState<PreparedImage>()
  const [result, setResult] = useState<PreparedImage>()
  const [working, setWorking] = useState(false)
  const original = useFileSize(image?.size ?? 0)
  const actual = useFileSize(result?.size ?? image?.size ?? 0)
  const limit = useFileSize(imageLimits.send)
  const compress = Boolean(image && needsCompression(image))
  useEffect(() => () => pending.current?.abort(), [])

  function cancel() {
    pending.current?.abort()
    pending.current = null
    setImage(undefined)
    setResult(undefined)
    setWorking(false)
  }
  async function select(file: File) {
    pending.current?.abort()
    const operation = new AbortController()
    pending.current = operation
    setWorking(true)
    try {
      const image = await inspectImage(file)
      if (!operation.signal.aborted) setImage(image)
    } catch (error) {
      if (!operation.signal.aborted) pushToast({ type: 'error', title: error instanceof Error && !(error instanceof DOMException)
        ? message(error.message) : t('无法读取此图片。') })
    } finally {
      if (pending.current === operation) { pending.current = null; setWorking(false) }
    }
  }
  async function confirm() {
    if (!image || pending.current) return
    const operation = new AbortController()
    pending.current = operation
    setWorking(true)
    try {
      const file = result ?? (compress ? await compressImage(image, operation.signal) : image)
      operation.signal.throwIfAborted()
      if (compress) setResult(file)
      await send(file, operation.signal)
      if (!operation.signal.aborted) cancel()
    } catch {
      if (!operation.signal.aborted) pushToast({ type: 'error', title: t(compress && !result ? '无法压缩或发送此图片。' : '图片发送失败。') })
    } finally {
      if (pending.current === operation) { pending.current = null; setWorking(false) }
    }
  }
  return <>
    <input ref={picker} hidden type="file" accept="image/*" aria-label={t('选择图片')} onChange={event => {
      const file = event.currentTarget.files?.[0]
      event.currentTarget.value = ''
      if (file) void select(file)
    }} />
    <Button type="button" size="icon" variant="ghost" aria-label={t('选择图片')} title={t('选择图片')}
      disabled={disabled || working} onClick={() => picker.current?.click()}><ImagePlus size={18} /></Button>
    {image && createPortal(<Dialog title={t(compress ? '图片需要压缩才能发送' : '发送图片？')} onClose={cancel}>
      <div className="image-confirm form-stack">
        <BlobImage blob={(result ?? image).blob} alt={t('图片预览')} width={image.width} height={image.height} />
        <p className="image-file-name">{image.fileName}</p>
        <dl className="stat-list">
          <div><dt>{t('原始文件大小')}</dt><dd>{original}</dd></div>
          <div><dt>{t('图片尺寸')}</dt><dd>{image.width} × {image.height}</dd></div>
          {compress && <div><dt>{t(result ? '压缩后大小' : '压缩后大小上限')}</dt><dd>{result ? actual : limit}</dd></div>}
        </dl>
        {compress && image.mimeType === 'image/gif' && <p className="form-note">{t('压缩会转为静态图片，GIF 动画将丢失。')}</p>}
        {working && <p className="form-note" role="status">{t(compress && !result ? '正在压缩图片…' : '正在准备发送图片…')}</p>}
        <div className="form-actions">
          <Button type="button" variant="secondary" onClick={cancel}>{t('取消')}</Button>
          <Button type="button" disabled={disabled || working} onClick={() => void confirm()}>{t(compress && !result ? '压缩并发送' : '发送图片')}</Button>
        </div>
      </div>
    </Dialog>, document.body)}
  </>
}
