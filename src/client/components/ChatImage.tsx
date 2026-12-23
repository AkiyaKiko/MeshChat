import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, Sticker } from 'lucide-react'
import { useI18n } from '../i18n'
import type { ImageAttachment, ImagePresentation, ImageTransfer } from '../rtc/types'
import { BlobImage } from './BlobImage'
import { MemeEditor, type MemeSource } from './MemeEditor'
import { Button } from './ui/Button'
import { Progress } from './komponents/progress'
import { IconAction } from './ui/IconAction'
import { Dialog } from './Dialog'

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
  return <Button asChild variant="secondary"><a ref={ref} download={name}><Download size={16} />{t('保存图片')}</a></Button>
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
  const Container = presentation === 'inline' ? 'span' : 'div'
  return <Container className={'chat-image chat-image-' + presentation}>
    {blob && <span className="image-actions">
      <button className="image-preview" type="button" aria-label={t('预览图片：{name}', { name: image.fileName })} onClick={() => setExpanded(true)}>
        <BlobImage blob={blob} alt={alt} width={image.width} height={image.height} loading="lazy" />
      </button>
      {canSaveMeme && <IconAction className="image-meme" label={t('保存为我的 Meme')} onClick={save}><Sticker size={15} /></IconAction>}
    </span>}
    {presentation === 'block' && <span className="image-caption"><span>{image.fileName}</span><span>{size}</span></span>}
    {status && <span className={'image-transfer image-' + status.state}>
      {t(stateNames[status.state])}{status.issue && <> · {t(issues[status.issue])}</>}
    </span>}
    {status?.progress !== undefined && (presentation === 'inline'
      ? <progress max={1} value={status.progress} aria-label={t(stateNames[status.state])} />
      : <Progress className="image-progress" max={1} value={status.progress} thickness={4}
        aria-label={t(stateNames[status.state])} />)}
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
  </Container>
}
