import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Smile } from 'lucide-react'
import { useI18n } from '../i18n'
import { Button } from './ui/Button'

const groups = {
  '常用': [['👍', 'thumbs up like', '点赞 赞', 'いいね'], ['❤️', 'heart love', '爱 心', 'ハート'], ['😂', 'laugh tears', '笑哭 哈哈', '爆笑'],
    ['🎉', 'celebration party', '庆祝 派对', 'お祝い'], ['👋', 'wave hello', '挥手 你好', '手を振る'], ['🙏', 'thanks please pray', '谢谢 拜托', 'お願い 感謝'],
    ['✅', 'check done', '勾 完成', 'チェック']],
  '表情': [['😀', 'grin smile', '微笑 高兴', '笑顔'], ['😊', 'smile blush', '害羞 微笑', 'にっこり'], ['😁', 'grin happy', '大笑 开心', '笑顔'],
    ['😍', 'heart eyes love', '爱心 喜欢', '大好き'], ['😎', 'sunglasses cool', '墨镜 酷', 'サングラス'], ['🤔', 'thinking', '思考 想', '考える'],
    ['😢', 'cry sad', '哭 难过', '泣く'], ['😭', 'sobbing cry', '大哭', '号泣'], ['😴', 'sleep', '睡觉', '眠い'], ['🙃', 'upside down', '倒脸', '逆さま'],
    ['🥹', 'holding back tears', '感动', '感動'], ['😅', 'nervous laugh sweat', '尴尬 汗', '冷や汗'], ['🤩', 'star eyes', '星星眼', '目が星'],
    ['🫠', 'melt face', '融化', '溶ける']],
  '人物': [['🙌', 'raised hands', '举手 庆祝', '両手'], ['👏', 'clap applause', '鼓掌', '拍手'], ['🤝', 'handshake deal', '握手', '握手'],
    ['💪', 'muscle strong', '力量 加油', '力こぶ'], ['🤷', 'shrug', '耸肩', '肩をすくめる'], ['✌️', 'victory peace', '胜利 剪刀手', 'ピース'],
    ['🫶', 'heart hands', '比心', 'ハートの手']],
  '动物': [['🐶', 'dog', '狗', '犬'], ['🐱', 'cat', '猫', '猫'], ['🐼', 'panda', '熊猫', 'パンダ'], ['🐸', 'frog', '青蛙', 'カエル'],
    ['🐻', 'bear', '熊', 'クマ'], ['🐧', 'penguin', '企鹅', 'ペンギン'], ['🦊', 'fox', '狐狸', 'キツネ']],
  '食物': [['🍔', 'burger', '汉堡', 'ハンバーガー'], ['🍕', 'pizza', '披萨', 'ピザ'], ['🍜', 'ramen noodles', '拉面', 'ラーメン'],
    ['🍣', 'sushi', '寿司', 'すし'], ['🍰', 'cake', '蛋糕', 'ケーキ'], ['☕', 'coffee', '咖啡', 'コーヒー'], ['🧋', 'bubble tea', '奶茶', 'タピオカ']],
  '活动': [['⚽', 'soccer football', '足球', 'サッカー'], ['🎮', 'game controller', '游戏', 'ゲーム'], ['🎵', 'music', '音乐', '音楽'],
    ['🎨', 'paint art', '画画', '絵画'], ['🏆', 'trophy prize', '奖杯', 'トロフィー'], ['🏃', 'run', '跑步', 'ランニング']],
  '旅行': [['✈️', 'airplane travel', '飞机', '飛行機'], ['🚗', 'car', '汽车', '車'], ['🚆', 'train', '火车', '電車'],
    ['🗺️', 'map', '地图', '地図'], ['🏖️', 'beach', '海滩', 'ビーチ'], ['🌍', 'earth world', '地球', '地球']],
  '物品': [['💻', 'laptop computer', '电脑', 'ノートパソコン'], ['🎧', 'headphones', '耳机', 'ヘッドホン'], ['📷', 'camera', '相机', 'カメラ'],
    ['💡', 'idea light', '灯泡 灵感', '電球'], ['📚', 'books', '书', '本'], ['🎁', 'gift', '礼物', 'プレゼント']],
  '符号': [['✨', 'sparkles stars', '闪光 星星', 'キラキラ'], ['🔥', 'fire', '火 热门', '火'], ['💯', 'hundred percent perfect', '满分', '百点'],
    ['❓', 'question', '问号', 'はてな'], ['❌', 'wrong cross', '叉 错误', 'バツ'], ['🔔', 'bell', '铃铛', 'ベル'], ['💬', 'chat bubble', '聊天', '吹き出し']],
} as const
type Group = keyof typeof groups
const keys = Object.keys(groups) as Group[]
const all = Object.values(groups).flat()
const unique = [...new Map(all.map(emoji => [emoji[0], emoji])).values()]

export function EmojiPicker({ insert, rememberSelection }: { insert(emoji: string): void; rememberSelection(): void }) {
  const { t, language } = useI18n()
  const id = useId()
  const container = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [group, setGroup] = useState<Group>('常用')
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean)
  const visible = words.length ? unique.filter(item => words.every(word => item.some(value => value.includes(word)))) : groups[group]
  const index = Math.min(active, Math.max(visible.length - 1, 0))
  function close(focus: boolean) {
    setOpen(false)
    if (focus) container.current?.querySelector('button')?.focus()
  }
  useEffect(() => {
    if (!open) return
    search.current?.focus()
    const outside = (event: PointerEvent) => { if (!container.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); close(true) }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape) }
  }, [open])
  function focus(index: number) {
    const next = Math.min(visible.length - 1, Math.max(0, index))
    setActive(next)
    grid.current?.querySelectorAll('button')[next]?.focus()
  }
  function navigate(event: KeyboardEvent) {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
    if (event.key in step || event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      focus(event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1 : index + step[event.key])
    }
  }
  return <div className="emoji-picker" ref={container}>
    <Button type="button" size="icon" variant="ghost" aria-label={t('Emoji')} title={t('Emoji')} aria-expanded={open}
      aria-controls={open ? id : undefined} onPointerDown={rememberSelection} onClick={() => setOpen(value => !value)}><Smile size={18} /></Button>
    {open && <section id={id} className="emoji-popover" aria-label={t('Emoji')}>
      <input ref={search} type="search" aria-label={t('搜索 Emoji')} placeholder={t('搜索 Emoji')}
        value={query} onChange={event => { setQuery(event.target.value); setActive(0) }}
        onKeyDown={event => { if (event.key === 'ArrowDown' && visible.length) { event.preventDefault(); focus(0) } }} />
      <div className="emoji-categories" aria-label={t('Emoji 分类')}>
        {keys.map(key => <button type="button" key={key} aria-pressed={!query && group === key}
          onClick={() => { setGroup(key); setQuery(''); setActive(0) }}>{t(key)}</button>)}
      </div>
      <div className="emoji-grid" ref={grid} role="group" aria-label={t('Emoji')}>
        {visible.map((item, position) => <button type="button" key={item[0]} tabIndex={position === index ? 0 : -1}
          title={item[language === 'en' ? 1 : language === 'ja' ? 3 : 2]} aria-label={item[language === 'en' ? 1 : language === 'ja' ? 3 : 2]}
          onFocus={() => setActive(position)} onKeyDown={navigate} onClick={() => insert(item[0])}>{item[0]}</button>)}
      </div>
      {!visible.length && <small>{t('未找到匹配的 Emoji。')}</small>}
    </section>}
  </div>
}
