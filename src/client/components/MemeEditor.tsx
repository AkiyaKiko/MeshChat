import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { compressImage, inspectImage, needsCompression, originalMemeLimits, type PreparedImage } from '../rtc/imageFiles'
import { memeCapacity, refreshEmojis, renameMeme, saveMeme, type CustomEmoji } from '../state/customEmojis'
import { pushToast } from '../state/toasts'
import { BlobImage } from './BlobImage'
import { Dialog } from './Dialog'
import { Button } from './ui/Button'

export type MemeSource = { blob: Blob; fileName: string }

export function MemeEditor({ source, current, close }: { source?: MemeSource; current?: CustomEmoji; close(): void }) {
  const { t, message } = useI18n()
  const [name, setName] = useState(current?.name ?? '')
  const [image, setImage] = useState<PreparedImage>()
  const [problem, setProblem] = useState('')
  const [working, setWorking] = useState(false)
  const operation = useRef<AbortController>(null)
  const [compress, setCompress] = useState(true)
  const work = Boolean(image && compress)

  useEffect(() => {
    const controller = new AbortController()
    operation.current = controller
    if (source) void (async () => {
      try {
        const limit = memeCapacity(await refreshEmojis())
        controller.signal.throwIfAborted()
        if (limit) throw new Error(limit)
        const prepared = await inspectImage(source.blob, source.fileName, true)
        controller.signal.throwIfAborted()
        setImage(prepared)
        setName(prepared.fileName.replace(/\.[^.]+$/, ''))
      } catch (error) {
        if (!controller.signal.aborted) setProblem(error instanceof Error && !(error instanceof DOMException)
          ? error.message : '无法读取此图片。')
      }
    })()
    return () => controller.abort()
  }, [source])

  async function submit(original = false) {
    const signal = operation.current?.signal
    if (!signal || signal.aborted || working || (!current && !image)) return
    setWorking(true)
    setProblem('')
    try {
      if (current) await renameMeme(current.id, name)
      else if (image) {
        const result = await saveMeme(work && !original ? await compressImage(image, signal, true) : image, name, signal)
        if (!signal.aborted) pushToast({ type: result.duplicate ? 'info' : 'success', title: t(result.duplicate ? '这张图片已在 Meme 库中。' : '已保存到我的 Meme。') })
      }
      if (!signal.aborted) close()
    } catch (error) {
      if (!signal.aborted) setProblem(error instanceof DOMException
        ? error.name === 'QuotaExceededError' ? '浏览器存储空间不足，请先删除部分 Meme。' : '无法访问本地 Meme 库。'
        : error instanceof Error ? error.message : '无法访问本地 Meme 库。')
    } finally { if (!signal.aborted) setWorking(false) }
  }

  return <Dialog title={t(current ? '编辑 Meme 名称' : '保存为我的 Meme')} onClose={working ? () => {} : close}>
    <div className="form-stack image-confirm">
      {image && <BlobImage blob={image.blob} width={image.width} height={image.height} alt={t('图片预览')} />}
      {!image && !current && !problem && <p role="status">{t('正在读取图片…')}</p>}
      <label>{t('Meme 名称')}<input disabled={working || (!image && !current)} maxLength={100}
        value={name} onChange={event => setName(event.currentTarget.value)} onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(!compress) }
        }} /></label>
      {work && <p className="form-note">{t('保存时会将图片缩小至 128 像素、128 KB 以内。')}</p>}
      {work && image?.mimeType === 'image/gif' && <p className="form-note">{t('压缩会转为静态图片，GIF 动画将丢失。')}</p>}
      {image && <label className="toggle-line"><span>{t('压缩附件')}</span>
        <input type="checkbox" checked={compress} disabled={working || needsCompression(image, originalMemeLimits)}
          onChange={e => setCompress(e.currentTarget.checked)} /></label>}
      {problem && <p role="alert" className="form-error">{message(problem)}</p>}
      <div className="form-actions">
        <Button type="button" variant="secondary" disabled={working} onClick={close}>{t('取消')}</Button>
        <Button type="button" disabled={working || (!image && !current)} onClick={() => void submit(!compress)}>
          {t(work ? '压缩并保存' : image ? '保存原图' : '保存')}</Button>
      </div>
    </div>
  </Dialog>
}
