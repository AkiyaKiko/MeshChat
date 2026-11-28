import { ChevronRight, Clock3, History, Radio, Trash2 } from 'lucide-react'
import { useStore } from 'zustand'
import { useI18n } from '../i18n'
import { recentRooms, removeRecent, useRecentStatus, type RecentStatus } from '../state/recentRooms'
import { pushToast } from '../state/toasts'
import type { RoomInfo } from '../state/protocol'

const labels: Record<RecentStatus, '正在核对…' | '活动中 · {count} 人在线' | '房间存在 · 暂无成员' | '房间已结束 · 建议删除' | '暂时无法核对房间状态'> = {
  checking: '正在核对…', active: '活动中 · {count} 人在线', available: '房间存在 · 暂无成员',
  ended: '房间已结束 · 建议删除', unreachable: '暂时无法核对房间状态',
}

export function RecentRooms({ room, check, join }: {
  room?: { id: string; name: string; count: number }; check(id: string): Promise<RoomInfo>; join(id: string): void;
}) {
  const { t, language } = useI18n()
  const list = useStore(recentRooms, state => state.list)
  const { get, refresh } = useRecentStatus(list, room, check)
  return <section className="detail-section">
    <div className="section-head"><h2><History />{t('最近访问')}</h2>{list.length > 0 && <div className="recent-actions">
      <button className="text-action" onClick={async () => {
        const result = await refresh()
        if (result.length) pushToast({ type: result.includes('unreachable') ? 'warning' : 'success', key: 'recent-check',
          title: t(result.includes('unreachable') ? '暂时无法核对部分房间。' : '最近房间状态已更新。') })
      }}>{t('重新检查')}</button>
      <button className="text-action" onClick={() => removeRecent()}>{t('清除记录')}</button>
    </div>}</div>
    <div className="recent-panel">{list.length === 0
      ? <div className="empty-recent"><div className="empty-icon"><Clock3 /></div><h3>{t('还没有访问过房间')}</h3><p>{t('加入过的房间会出现在此浏览器中。')}</p></div>
      : <ul>{list.map(item => {
        const result = get(item.id)
        const ended = result.status === 'ended'
        const name = result.name ?? item.name
        const data = <><span className="small-tile"><Radio /></span><span><strong>{name}</strong>
          <small className={'recent-' + result.status}>{t(labels[result.status], { count: result.count ?? 0 })}</small>
          <small>{new Date(item.date).toLocaleString(language, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</small></span></>
        return <li key={item.id}>{ended
          ? <div className="recent-entry">{data}<button className="recent-remove" aria-label={t('删除记录：{name}', { name })} onClick={() => removeRecent(item.id)}><Trash2 size={16} /></button></div>
          : <button className="recent-entry" onClick={() => join(item.id)}>{data}<ChevronRight size={16} /></button>}</li>
      })}</ul>}
    </div>
  </section>
}
