import { AudioLines, DoorOpen, LayoutGrid, LogOut, Mic, MicOff, Settings2, UsersRound, Volume2, VolumeX } from 'lucide-react'
import type { MeshChat } from '../state/useMeshChat'
import { useI18n } from '../i18n'
import { roomStatusText } from './connectionLabels'

export function WorkspaceSidebar({ app, view, lobby, room, settings, leave }: {
  app: MeshChat; view: 'lobby' | 'room' | 'settings'; lobby(): void; room(): void; settings(): void; leave(): void;
}) {
  const { t } = useI18n()
  const current = (page: typeof view) => view === page ? 'page' as const : undefined
  const microphone = t(app.media.muted ? '开启麦克风' : '静音麦克风')
  const speakers = t(app.media.deafened ? '恢复扬声器' : '静音扬声器')
  return <aside className="sidebar">
    <a href="/" className="brand" onClick={event => { event.preventDefault(); lobby() }}>
      <span className="brand-icon"><AudioLines size={23} /></span><span>MeshChat<small>{t('点对点语音')}</small></span>
    </a>
    <nav aria-label={t('主导航')}><p>{t('工作区')}</p>
      <button aria-current={current('lobby')} onClick={lobby}><LayoutGrid size={18} />{t('语音大厅')}</button>
      {app.room && <button aria-current={current('room')} onClick={room}><DoorOpen size={18} />{t('当前房间')}</button>}
      <button aria-current={current('settings')} onClick={settings}><Settings2 size={18} />{t('设置')}</button>
    </nav>
    {app.room && view !== 'room' && <section className="active-room-card" aria-label={t('当前房间')}>
      <strong>{app.room.name}</strong>
      <div className="active-room-status">
        <span className="room-status"><i className={app.status === 'connected' ? 'online' : ''} />{t(roomStatusText[app.status])}</span>
        <span><UsersRound size={14} />{t('{count} 人在线', { count: app.members.length })}</span>
        <span>{app.media.muted ? <MicOff size={14} /> : <Mic size={14} />}{t(app.media.muted ? '已静音' : '麦克风已开')}</span>
      </div>
      <div className="active-room-actions">
        <button className="text-action" onClick={room} title={t('返回当前房间')} aria-label={t('返回当前房间')}><DoorOpen size={16} />{t('返回当前房间')}</button>
        <button className="active-room-toggle" disabled={!app.mesh} title={microphone} aria-label={microphone}
          aria-pressed={app.media.muted} onClick={() => void app.setMuted(!app.media.muted).catch(() => {})}>
          {app.media.muted ? <MicOff size={17} /> : <Mic size={17} />}
        </button>
        <button className="active-room-toggle" disabled={!app.mesh} title={speakers} aria-label={speakers}
          aria-pressed={app.media.deafened} onClick={() => app.mesh?.setDeafened(!app.media.deafened)}>
          {app.media.deafened ? <VolumeX size={17} /> : <Volume2 size={17} />}
        </button>
        <button className="active-room-leave" onClick={leave} disabled={app.busy} title={t('退出当前房间')} aria-label={t('退出当前房间')}><LogOut size={17} /></button>
      </div>
    </section>}
  </aside>
}
