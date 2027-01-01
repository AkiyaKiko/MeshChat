import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, Sticker } from 'lucide-react'
import { useI18n } from '../i18n'
import type { ImageAttachment, ImagePresentation, ImageTransfer } from '../rtc/types'
import { BlobImage } from './BlobImage'
import { MemeEditor, type MemeSource } from './MemeEditor'
import { Button } from './ui/Button'
import { IconAction } from './ui/IconAction'
import { Dialog } from './Dialog'
import { isVideo } from '../rtc/imageFiles'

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
  return <a className="button btn-secondary" ref={ref} download={name}><Download size={16} />{t(isVideo(blob.type) ? '保存视频' : '保存图片')}</a>
}

function Video({ blob }: { blob: Blob }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const video = ref.current!
    const url = URL.createObjectURL(blob)
    video.src = url
    return () => { video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url) }
  }, [blob])
  return <video className="chat-video" ref={ref} controls preload="metadata" playsInline />
}

export function ChatImage({ image, username, status, blob, presentation = 'block', canSaveMeme }: {
  image: ImageAttachment; username: string; status?: ImageTransfer; blob?: Blob; presentation?: ImagePresentation; canSaveMeme: boolean;
}) {
  const { t, language } = useI18n()
  const [expanded, setExpanded] = useState(false)
  const [meme, setMeme] = useState<MemeSource>()
  if (!blob && expanded) setExpanded(false)
  if (!blob && meme) setMeme(undefined)
  const mb = image.size >= 100_000
  const size = new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format(image.size / (mb ? 1_000_000 : 1000)) + (mb ? ' MB' : ' KB')
  const stateNames = { sending: '图片发送中', receiving: '图片接收中', failed: '图片传输失败', unavailable: '图片暂不可用' } as const
  const issues = { closed: '文件通道已关闭。', timeout: '图片传输超时。', invalid: '图片校验失败或文件已从缓存移除。', busy: '文件传输队列已满。' } as const
  const alt = t('来自 {name} 的图片', { name: username })
  const save = () => { if (blob) setMeme({ blob, fileName: image.fileName }) }
  const video = isVideo(image.mimeType)
  return <span className={'chat-image chat-image-' + presentation}>
    {blob && video && <span className="chat-video-file"><Video blob={blob} /><SaveImage blob={blob} name={image.fileName} /></span>}
    {blob && !video && <span className="image-actions">
      <button className="image-preview" type="button" aria-label={t('预览图片：{name}', { name: image.fileName })} onClick={() => setExpanded(true)}>
        <BlobImage blob={blob} alt={alt} width={image.width} height={image.height} loading="lazy" />
      </button>
      {canSaveMeme && <IconAction className="image-meme" label={t('保存为我的 Meme')} onClick={save}><Sticker size={15} /></IconAction>}
    </span>}
    {presentation === 'block' && <span className="image-caption"><span>{image.fileName}</span><span>{size}</span></span>}
    {status && <span className={'image-transfer image-' + status.state}>
      {t(stateNames[status.state])}{status.issue && <> · {t(issues[status.issue])}</>}
      {status.progress !== undefined && <progress max={1} value={status.progress} aria-label={t(stateNames[status.state])} />}
    </span>}
    {expanded && blob && createPortal(<Dialog title={t('图片预览')} onClose={() => setExpanded(false)} wide>
      <div className="image-lightbox form-stack">
        <BlobImage blob={blob} alt={alt} width={image.width} height={image.height} />
        <div className="form-actions">
          <SaveImage blob={blob} name={image.fileName} />
          {canSaveMeme && <Button type="button" variant="secondary" onClick={save}><Sticker size={16} />{t('保存为我的 Meme')}</Button>}
        </div>
      </div>
    </Dialog>, document.body)}
    {meme && blob && createPortal(<MemeEditor source={meme} close={() => setMeme(undefined)} />, document.body)}
  </span>
}
