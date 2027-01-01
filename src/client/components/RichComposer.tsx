import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { ImagePlus, Send } from 'lucide-react'
import { useI18n } from '../i18n'
import { chatLimits, segmentText, validSegments, type ComposerSegment } from '../rtc/chatSegments'
import { compressImage, inspectMedia, isVideo, type PreparedImage } from '../rtc/imageFiles'
import { compressVideo } from '../rtc/videoCompression'
import type { MeshTransport } from '../rtc'
import type { CustomEmoji } from '../state/customEmojis'
import { pushToast } from '../state/toasts'
import { BlobImage } from './BlobImage'
import { Dialog } from './Dialog'
import { EmojiPicker } from './EmojiPicker'
import { Button } from './ui/Button'

type Picture = Extract<ComposerSegment, { type: 'image' }>
type Token = { part: Picture; url: string }
type Preparation = { files: PreparedImage[]; range: Range; controller: AbortController }
const limitMessage = '每条消息最多 2000 个字符、4 个附件，附件合计最多 1024 MB。'

function readDraft(root: Node, tokens: Map<string, Token>) {
  const parts: ComposerSegment[] = []
  function text(value: string) {
    if (!value) return
    const last = parts[parts.length - 1]
    if (last?.type === 'text') last.text += value
    else parts.push({ type: 'text', text: value })
  }
  function visit(node: Node) {
    if (node.nodeType === Node.TEXT_NODE) { text((node.nodeValue ?? '').replace(/\u00a0/g, ' ')); return }
    if (node instanceof HTMLElement) {
      const id = node.dataset.attachment
      if (id) {
        const part = tokens.get(id)?.part
        if (part) parts.push(part)
        return
      }
      if (node.tagName === 'BR') {
        if (node.nextSibling) text('\n')
        return
      }
      if ((node.tagName === 'DIV' || node.tagName === 'P') && node.previousSibling) text('\n')
    }
    for (const child of node.childNodes) visit(child)
  }
  for (const child of root.childNodes) visit(child)
  return parts
}

function currentRange(root: HTMLElement) {
  const selection = window.getSelection()
  if (selection?.rangeCount && root.contains(selection.getRangeAt(0).commonAncestorContainer)) return selection.getRangeAt(0).cloneRange()
}

function focusRange(root: HTMLElement, range: Range) {
  root.focus({ preventScroll: true })
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

function rangeAtPoint(x: number, y: number) {
  if (typeof document.caretPositionFromPoint === 'function') {
    const position = document.caretPositionFromPoint(x, y)
    if (!position) return
    const range = document.createRange()
    range.setStart(position.offsetNode, position.offset)
    return range
  }
  return document.caretRangeFromPoint?.(x, y) ?? undefined
}

export function RichComposer({ mesh, beforeSend }: { mesh: MeshTransport | null; beforeSend(): void }) {
  const { t, message } = useI18n()
  const field = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const selection = useRef<Range>(null)
  const tokens = useRef(new Map<string, Token>())
  const dragged = useRef<string>(null)
  const preparing = useRef<AbortController>(null)
  const sending = useRef<AbortController>(null)
  const [empty, setEmpty] = useState(true)
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<Preparation>()
  const [compressAttachments, setCompressAttachments] = useState(true)
  const [compressing, setCompressing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [composing, setComposing] = useState(false)

  useEffect(() => {
    const root = field.current
    const pictures = tokens.current
    const remember = () => {
      const range = root && currentRange(root)
      if (range) selection.current = range
    }
    const viewport = window.visualViewport
    const showEditor = () => {
      if (root && document.activeElement === root && viewport && root.getBoundingClientRect().bottom > viewport.height + viewport.offsetTop) {
        root.scrollIntoView({ block: 'nearest' })
      }
    }
    document.addEventListener('selectionchange', remember)
    viewport?.addEventListener('resize', showEditor)
    return () => {
      document.removeEventListener('selectionchange', remember)
      viewport?.removeEventListener('resize', showEditor)
      preparing.current?.abort()
      sending.current?.abort()
      for (const token of pictures.values()) URL.revokeObjectURL(token.url)
      pictures.clear()
    }
  }, [])
  useEffect(() => () => mesh?.setTyping(false), [mesh])

  function rememberSelection() {
    const range = field.current && currentRange(field.current)
    if (range) selection.current = range
  }
  function atCaret() {
    const root = field.current!
    const range = selection.current?.cloneRange()
    if (range && root.contains(range.commonAncestorContainer)) return range
    const end = document.createRange()
    end.selectNodeContents(root)
    end.collapse(false)
    return end
  }
  function changed() {
    const root = field.current!
    const parts = readDraft(root, tokens.current)
    const used = new Set([...root.querySelectorAll<HTMLElement>('[data-attachment]')].map(node => node.dataset.attachment))
    for (const [id, token] of tokens.current) {
      if (used.has(id)) continue
      URL.revokeObjectURL(token.url)
      tokens.current.delete(id)
    }
    const hasContent = parts.some(part => part.type === 'image' || part.text.trim() !== '')
    setEmpty(!hasContent)
    setFailure(validSegments(parts) ? '' : limitMessage)
    mesh?.setTyping(hasContent)
  }
  function tokenNode(part: Picture) {
    const id = crypto.randomUUID()
    const url = URL.createObjectURL(part.image.blob)
    tokens.current.set(id, { part, url })
    const token = document.createElement('span')
    token.dataset.attachment = id
    token.className = 'composer-picture composer-picture-' + part.presentation
    token.contentEditable = 'false'
    token.tabIndex = 0
    token.draggable = true
    token.setAttribute('aria-label', part.image.fileName)
    token.title = t('拖动图片可调整位置，按 Delete 可移除。')
    const image = document.createElement('img')
    image.src = url
    image.alt = part.image.fileName
    image.draggable = false
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'composer-remove'
    remove.textContent = '×'
    remove.setAttribute('aria-label', t('移除图片：{name}', { name: part.image.fileName }))
    remove.addEventListener('click', () => removeToken(token))
    token.append(isVideo(part.image.mimeType) ? document.createTextNode(part.image.fileName + ' ') : image, remove)
    return token
  }
  function insert(parts: ComposerSegment[], target = atCaret()) {
    const root = field.current
    if (!root || !root.contains(target.commonAncestorContainer)) return false
    const old = readDraft(root, tokens.current)
    const removed = readDraft(target.cloneContents(), tokens.current)
    const retained = old.filter(part => part.type === 'image' && !removed.some(item => item.type === 'image' && item.image === part.image))
    const prospective: ComposerSegment[] = [...retained, ...parts.filter(part => part.type === 'image'), {
      type: 'text', text: segmentText(old).slice(segmentText(removed).length) + segmentText(parts),
    }]
    if (!validSegments(prospective)) { setFailure(limitMessage); return false }
    const fragment = document.createDocumentFragment()
    for (const part of parts) fragment.append(part.type === 'text' ? document.createTextNode(part.text) : tokenNode(part))
    const last = fragment.lastChild
    if (!last) return false
    target.deleteContents()
    target.insertNode(fragment)
    target.setStartAfter(last)
    target.collapse(true)
    selection.current = target
    changed()
    if (!document.querySelector('dialog[open]')) focusRange(root, target)
    else requestAnimationFrame(() => { if (root.isConnected && root.contains(target.commonAncestorContainer)) focusRange(root, target) })
    return true
  }
  function cancelPreparation() {
    preparing.current?.abort()
    preparing.current = null
    setConfirm(undefined)
    setCompressing(false)
    setBusy(false)
  }
  async function prepare(files: File[], range: Range) {
    if (!files.length || preparing.current || sending.current) return
    if (files.length > chatLimits.attachments) { setFailure(limitMessage); return }
    const controller = new AbortController()
    preparing.current = controller
    setBusy(true)
    try {
      const images: PreparedImage[] = []
      for (const file of files) {
        images.push(await inspectMedia(file))
        controller.signal.throwIfAborted()
      }
      setCompressAttachments(true)
      setConfirm({ files: images, range, controller })
      return
    } catch (error) {
      if (!controller.signal.aborted) pushToast({ type: 'error', title: error instanceof Error && !(error instanceof DOMException)
        ? message(error.message) : t('无法读取此图片。') })
    }
    if (!controller.signal.aborted) cancelPreparation()
  }
  async function insertPrepared(preparation: Preparation, original = false) {
    const { signal } = preparation.controller
    setCompressing(true)
    try {
      const files: PreparedImage[] = []
      for (const image of preparation.files) files.push(original ? image : isVideo(image.mimeType)
        ? await compressVideo(image, signal) : await compressImage(image, signal))
      signal.throwIfAborted()
      insert(files.map(image => ({ type: 'image', presentation: 'block', image })), preparation.range)
      cancelPreparation()
    } catch (error) {
      if (!signal.aborted) pushToast({ type: 'error', title: error instanceof Error && !(error instanceof DOMException)
        ? message(error.message) : t('无法读取此图片。') })
    } finally { if (!signal.aborted) setCompressing(false) }
  }
  function paste(event: ClipboardEvent<HTMLDivElement>) {
    const items = [...event.clipboardData.items]
    const supported = (type: string) => type.startsWith('image/') || isVideo(type)
    const files = items.filter(item => item.kind === 'file' && supported(item.type)).flatMap(item => item.getAsFile() ?? [])
    const images = files.length ? files : [...event.clipboardData.files].filter(file => supported(file.type))
    const text = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n')
    if (!images.length && text && event.nativeEvent.isTrusted && event.clipboardData.types.every(type => type === 'text/plain')) return
    event.preventDefault()
    rememberSelection()
    if (text && !insert([{ type: 'text', text }])) return
    if (images.length) void prepare(images, atCaret())
  }
  function removeToken(node: HTMLElement) {
    const root = field.current!
    const range = document.createRange()
    range.setStartBefore(node)
    range.collapse(true)
    node.remove()
    focusRange(root, range)
    changed()
  }
  function key(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composing) return
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-attachment]')
    if (target && (event.key === 'Backspace' || event.key === 'Delete')) {
      event.preventDefault()
      removeToken(target)
      return
    }
    if (event.key !== 'Enter' || (event.target as HTMLElement).closest('button')) return
    event.preventDefault()
    if (event.shiftKey) { rememberSelection(); insert([{ type: 'text', text: '\n' }]) }
    else void submit()
  }
  function drop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    const root = field.current!
    const node = [...root.querySelectorAll<HTMLElement>('[data-attachment]')].find(item => item.dataset.attachment === dragged.current)
    const range = rangeAtPoint(event.clientX, event.clientY)
    if (!node || !range || !root.contains(range.startContainer) || node.contains(range.startContainer)) return
    range.insertNode(node)
    range.setStartAfter(node)
    range.collapse(true)
    focusRange(root, range)
    changed()
  }
  async function submit() {
    const root = field.current
    if (!root || !mesh || preparing.current || sending.current || composing) return
    const parts = readDraft(root, tokens.current)
    if (!parts.some(part => part.type === 'image' || part.text.trim())) return
    if (!validSegments(parts)) { setFailure(limitMessage); return }
    const controller = new AbortController()
    sending.current = controller
    setSubmitting(true)
    beforeSend()
    try {
      await mesh.sendRich(parts, controller.signal)
      if (!controller.signal.aborted) {
        root.replaceChildren()
        selection.current = null
        changed()
      }
    } catch (error) {
      if (!controller.signal.aborted) setFailure(error instanceof Error ? error.message : '消息发送失败。')
    } finally {
      if (!controller.signal.aborted) {
        sending.current = null
        setSubmitting(false)
      }
    }
  }

  return <form className="composer" onSubmit={event => { event.preventDefault(); void submit() }}>
    {failure && <p role="alert">{message(failure)}</p>}
    <div ref={field} className="composer-field" role="textbox" aria-label={t('聊天消息')} aria-multiline="true"
      aria-readonly={submitting} aria-placeholder={t('输入消息…')} data-placeholder={t('输入消息…')} data-empty={empty}
      contentEditable={!submitting} tabIndex={0} onInput={changed} onBlur={() => mesh?.setTyping(false)}
      onCompositionStart={() => setComposing(true)} onCompositionEnd={() => { setComposing(false); changed() }}
      onKeyDown={key} onPaste={paste} onDragStart={event => {
        const token = (event.target as HTMLElement).closest<HTMLElement>('[data-attachment]')
        dragged.current = token?.dataset.attachment ?? null
        if (dragged.current) { event.dataTransfer.setData('application/x-meshchat-attachment', dragged.current); event.dataTransfer.effectAllowed = 'move' }
      }} onDragEnd={() => { dragged.current = null }}
      onDragOver={event => { if (dragged.current) event.preventDefault() }} onDrop={drop} />
    <div className="composer-controls">
      <EmojiPicker disabled={!mesh || busy || submitting} rememberSelection={rememberSelection}
        insert={value => insert([typeof value === 'string' ? { type: 'text', text: value }
          : { type: 'image', presentation: 'inline', image: renameForChat(value) }])} />
      <input ref={fileInput} hidden type="file" multiple accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm"
        aria-label={t('选择图片或视频')} onChange={event => {
          const files = [...(event.currentTarget.files ?? [])]
          event.currentTarget.value = ''
          void prepare(files, atCaret())
        }} />
      <Button type="button" size="icon" variant="ghost" aria-label={t('选择图片或视频')} title={t('选择图片或视频')}
        disabled={!mesh || busy || submitting} onPointerDown={rememberSelection} onClick={() => fileInput.current?.click()}><ImagePlus size={18} /></Button>
      {busy && !confirm && <small role="status">{t('正在准备图片…')}</small>}
      <Button type="submit" size="icon" disabled={empty || !mesh || busy || submitting || composing}
        aria-label={t('发送消息')}><Send size={17} /></Button>
    </div>
    {confirm && createPortal(<Dialog title={t('选择图片质量')} onClose={cancelPreparation}>
      <div className="form-stack image-confirm">
        {confirm.files.length === 1 && !isVideo(confirm.files[0].mimeType) && <BlobImage blob={confirm.files[0].blob} alt={t('图片预览')} />}
        {confirm.files.map((image, index) => <p className="image-file-name" key={index}>
          {image.fileName} · {!isVideo(image.mimeType) && <>{image.width} × {image.height} · </>}{(image.size / 1_000_000).toFixed(2)} MB
        </p>)}
        {confirm.files.some(image => image.mimeType !== 'image/jpeg') &&
          <p className="form-note">{t('使用原图可保留动画。压缩会将动图转为静态图片。')}</p>}
        <label className="toggle-line"><span>{t('压缩附件')}</span><input type="checkbox" checked={compressAttachments} disabled={compressing}
          onChange={event => setCompressAttachments(event.currentTarget.checked)} /></label>
        <p className="form-note">{t('图片压缩可能降低分辨率和画质；视频压缩会重新编码，可能降低画质和音质。')}</p>
        {compressing && <p role="status">{t('正在压缩附件…')}</p>}
        <div className="form-actions">
          <Button type="button" variant="secondary" onClick={cancelPreparation}>{t('取消')}</Button>
          <Button type="button" disabled={compressing} onClick={() => void insertPrepared(confirm, !compressAttachments)}>
            {t(compressAttachments ? '压缩并插入' : '使用原图')}</Button>
        </div>
      </div>
    </Dialog>, document.body)}
  </form>
}

function renameForChat(meme: CustomEmoji): PreparedImage {
  const extension = meme.fileName.slice(meme.fileName.lastIndexOf('.'))
  return { blob: meme.blob, fileName: meme.name + extension, mimeType: meme.mimeType, width: meme.width, height: meme.height, size: meme.size }
}
