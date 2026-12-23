import { Input } from './komponents/input'
import { motionProps } from '../lib/komponents-motion'
import { useEffect, useEffectEvent, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Clock, Pencil, Plus, Settings2, Smile, Sticker, Trash2 } from 'lucide-react'
import { useI18n } from '../i18n'
import { deleteMeme, emojiKey, noteEmoji, refreshEmojis, useEmojiLibrary, type CustomEmoji, type EmojiChoice } from '../state/customEmojis'
import { pushToast } from '../state/toasts'
import { BlobImage } from './BlobImage'
import { MemeEditor, type MemeSource } from './MemeEditor'
import { Button } from './ui/Button'
import { IconAction } from './ui/IconAction'

const presets = [
  ['👍', 'thumbs up like', '点赞 赞', 'いいね'], ['❤️', 'heart love', '爱 心', 'ハート'], ['😂', 'laugh tears', '笑哭 哈哈', '爆笑'],
    ['🎉', 'celebration party', '庆祝 派对', 'お祝い'], ['👋', 'wave hello', '挥手 你好', '手を振る'], ['🙏', 'thanks please pray', '谢谢 拜托', 'お願い 感謝'],
    ['✅', 'check done', '勾 完成', 'チェック'],
  ['😀', 'grin smile', '微笑 高兴', '笑顔'], ['😊', 'smile blush', '害羞 微笑', 'にっこり'], ['😁', 'grin happy', '大笑 开心', '笑顔'],
    ['😍', 'heart eyes love', '爱心 喜欢', '大好き'], ['😎', 'sunglasses cool', '墨镜 酷', 'サングラス'], ['🤔', 'thinking', '思考 想', '考える'],
    ['😢', 'cry sad', '哭 难过', '泣く'], ['😭', 'sobbing cry', '大哭', '号泣'], ['😴', 'sleep', '睡觉', '眠い'], ['🙃', 'upside down', '倒脸', '逆さま'],
    ['🥹', 'holding back tears', '感动', '感動'], ['😅', 'nervous laugh sweat', '尴尬 汗', '冷や汗'], ['🤩', 'star eyes', '星星眼', '目が星'],
    ['🫠', 'melt face', '融化', '溶ける'],
  ['🙌', 'raised hands', '举手 庆祝', '両手'], ['👏', 'clap applause', '鼓掌', '拍手'], ['🤝', 'handshake deal', '握手', '握手'],
    ['💪', 'muscle strong', '力量 加油', '力こぶ'], ['🤷', 'shrug', '耸肩', '肩をすくめる'], ['✌️', 'victory peace', '胜利 剪刀手', 'ピース'],
    ['🫶', 'heart hands', '比心', 'ハートの手'],
  ['🐶', 'dog', '狗', '犬'], ['🐱', 'cat', '猫', '猫'], ['🐼', 'panda', '熊猫', 'パンダ'], ['🐸', 'frog', '青蛙', 'カエル'],
    ['🐻', 'bear', '熊', 'クマ'], ['🐧', 'penguin', '企鹅', 'ペンギン'], ['🦊', 'fox', '狐狸', 'キツネ'],
  ['🍔', 'burger', '汉堡', 'ハンバーガー'], ['🍕', 'pizza', '披萨', 'ピザ'], ['🍜', 'ramen noodles', '拉面', 'ラーメン'],
    ['🍣', 'sushi', '寿司', 'すし'], ['🍰', 'cake', '蛋糕', 'ケーキ'], ['☕', 'coffee', '咖啡', 'コーヒー'], ['🧋', 'bubble tea', '奶茶', 'タピオカ'],
  ['⚽', 'soccer football', '足球', 'サッカー'], ['🎮', 'game controller', '游戏', 'ゲーム'], ['🎵', 'music', '音乐', '音楽'],
    ['🎨', 'paint art', '画画', '絵画'], ['🏆', 'trophy prize', '奖杯', 'トロフィー'], ['🏃', 'run', '跑步', 'ランニング'],
  ['✈️', 'airplane travel', '飞机', '飛行機'], ['🚗', 'car', '汽车', '車'], ['🚆', 'train', '火车', '電車'],
    ['🗺️', 'map', '地图', '地図'], ['🏖️', 'beach', '海滩', 'ビーチ'], ['🌍', 'earth world', '地球', '地球'],
  ['💻', 'laptop computer', '电脑', 'ノートパソコン'], ['🎧', 'headphones', '耳机', 'ヘッドホン'], ['📷', 'camera', '相机', 'カメラ'],
    ['💡', 'idea light', '灯泡 灵感', '電球'], ['📚', 'books', '书', '本'], ['🎁', 'gift', '礼物', 'プレゼント'],
  ['✨', 'sparkles stars', '闪光 星星', 'キラキラ'], ['🔥', 'fire', '火 热门', '火'], ['💯', 'hundred percent perfect', '满分', '百点'],
    ['❓', 'question', '问号', 'はてな'], ['❌', 'wrong cross', '叉 错误', 'バツ'], ['🔔', 'bell', '铃铛', 'ベル'], ['💬', 'chat bubble', '聊天', '吹き出し'],
] as const

const tabs = [
  { id: 'recent', label: '最近使用', Icon: Clock },
  { id: 'preset', label: '预设 Emoji', Icon: Smile },
  { id: 'custom', label: '自定义 Meme', Icon: Sticker },
] as const
const byEmoji = new Map<string, typeof presets[number]>(presets.map(item => [item[0], item]))

export function EmojiPicker({ insert, rememberSelection, disabled }: {
  insert(value: string | CustomEmoji): boolean; rememberSelection(): void; disabled: boolean;
}) {
  const { t, language } = useI18n()
  const id = useId()
  const container = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const upload = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<typeof tabs[number]['id']>('preset')
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [managing, setManaging] = useState(false)
  const [source, setSource] = useState<MemeSource>()
  const [editing, setEditing] = useState<CustomEmoji>()
  const items = useEmojiLibrary(state => state.items)
  const recent = useEmojiLibrary(state => state.recent)
  const byId = new Map(items.map(item => [item.id, item]))
  const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean)

  const choices: EmojiChoice[] = tab === 'recent' ? recent.filter(item => item.type === 'unicode' || byId.has(item.customEmojiId)).slice(0, 30)
    : tab === 'custom' ? items.map(item => ({ type: 'custom', customEmojiId: item.id }))
    : presets.map(([emoji]) => ({ type: 'unicode', emoji }))
  const visible = choices.filter(item => {
    const labels = item.type === 'unicode' ? byEmoji.get(item.emoji) ?? [item.emoji] : [byId.get(item.customEmojiId)?.name ?? '']
    return words.every(word => labels.some(value => value.toLocaleLowerCase().includes(word)))
  })
  const index = Math.min(active, Math.max(visible.length - 1, 0))
  const reportStorageError = useEffectEvent(() => pushToast({ type: 'error', title: t('无法访问本地 Meme 库。') }))

  useEffect(() => {
    if (!open) return
    search.current?.focus()
    let mounted = true
    void refreshEmojis().catch(() => { if (mounted) reportStorageError() })
    return () => { mounted = false }
  }, [open])
  useEffect(() => {
    if (!open || source || editing) return
    const outside = (event: PointerEvent) => { if (!container.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
        event.preventDefault()
        setOpen(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape) }
  }, [open, source, editing])

  function focus(position: number) {
    const next = Math.min(visible.length - 1, Math.max(0, position))
    if (next < 0) return
    setActive(next)
    grid.current?.querySelectorAll('button')[next]?.focus()
  }
  function navigate(event: KeyboardEvent) {
    const columns = grid.current ? getComputedStyle(grid.current).gridTemplateColumns.split(' ').length : 7
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }
    if (event.key in step || event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      focus(event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1 : index + step[event.key])
    }
  }
  function choose(choice: EmojiChoice) {
    const selected = choice.type === 'unicode' ? choice.emoji : byId.get(choice.customEmojiId)
    if (!disabled && selected && insert(selected)) noteEmoji(choice)
  }

  return <div className="emoji-picker" ref={container}>
    <Button ref={trigger} type="button" size="icon" variant="ghost" aria-label={t('Emoji')} title={t('Emoji')} aria-expanded={open}
      disabled={disabled} aria-controls={open ? id : undefined} onPointerDown={rememberSelection}
      onClick={() => setOpen(value => !value)}><Smile size={18} /></Button>
    {open && <section id={id} className="emoji-popover" aria-label={t('Emoji')} {...motionProps({ motion: 'fade', motionDuration: 140 })}>
      <Input ref={search} type="search" aria-label={t('搜索 Emoji')} placeholder={t('搜索 Emoji')}
        value={query} onChange={event => { setQuery(event.target.value); setActive(0) }}
        onKeyDown={event => { if (event.key === 'ArrowDown' && visible.length) { event.preventDefault(); focus(0) } }} />
      {tab === 'custom' && <div className="meme-tools">
        <input ref={upload} hidden type="file" accept="image/jpeg,image/png,image/webp,image/gif"
          aria-label={t('添加自定义 Emoji')} onChange={event => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) setSource({ blob: file, fileName: file.name })
          }} />
        <IconAction label={t('添加自定义 Emoji')} onClick={() => upload.current?.click()}><Plus size={17} /></IconAction>
        <IconAction label={t('管理 Meme')} aria-pressed={managing} onClick={() => setManaging(value => !value)}><Settings2 size={17} /></IconAction>
      </div>}
      {tab === 'custom' && managing
        ? <ul className="meme-management">{items.map(item => <li key={item.id}>
          <BlobImage blob={item.blob} alt="" /><span>{item.name}</span>
          <IconAction label={t('编辑 Meme 名称')} onClick={() => setEditing(item)}><Pencil size={14} /></IconAction>
          <IconAction label={t('删除自定义 Emoji')} onClick={() => void deleteMeme(item.id).catch(() => {
            pushToast({ type: 'error', title: t('无法访问本地 Meme 库。') })
          })}><Trash2 size={14} /></IconAction>
        </li>)}</ul>
        : <div className="emoji-grid" ref={grid} role="group" aria-label={t(tabs.find(option => option.id === tab)!.label)}>
          {visible.map((item, position) => {
            const meme = item.type === 'custom' ? byId.get(item.customEmojiId) : undefined
            const emoji = item.type === 'unicode' ? item.emoji : ''
            const label = meme?.name ?? byEmoji.get(emoji)?.[language === 'en' ? 1 : language === 'ja' ? 3 : 2] ?? emoji
            return <button type="button" key={emojiKey(item)} tabIndex={position === index ? 0 : -1}
              title={label} aria-label={label} onFocus={() => setActive(position)} onKeyDown={navigate} onClick={() => choose(item)}>
              {meme ? <BlobImage blob={meme.blob} alt="" loading="lazy" /> : emoji}
            </button>
          })}
        </div>}
      {!visible.length && <small>{t(query || tab === 'preset' ? '未找到匹配的 Emoji。' : tab === 'recent' ? '还没有最近使用的 Emoji。' : '还没有自定义 Meme。')}</small>}
      <div className="emoji-tabs">
        {tabs.map(({ id, label, Icon }) => <IconAction key={id} label={t(label)} aria-pressed={tab === id}
          onClick={() => { setTab(id); setQuery(''); setActive(0) }}><Icon size={17} /></IconAction>)}
      </div>
    </section>}
    {source && <MemeEditor source={source} close={() => setSource(undefined)} />}
    {editing && <MemeEditor current={editing} close={() => setEditing(undefined)} />}
  </div>
}
