import { DoorOpen, LayoutGrid, LogOut, Mic, MicOff, Settings2, UsersRound, Volume2, VolumeX } from 'lucide-react'
import type { MeshChat } from '../state/useMeshChat'
import { useI18n } from '../i18n'
import { roomStatusText } from './connectionLabels'
import { IconAction } from './ui/IconAction'
import { StatusDot } from './komponents/status-dot'

export function WorkspaceSidebar({ app, view, lobby, room, settings, leave }: {
  app: MeshChat; view: 'lobby' | 'room' | 'settings'; lobby(): void; room(): void; settings(): void; leave(): void;
}) {
  const { t } = useI18n()
  const current = (page: typeof view) => view === page ? 'page' as const : undefined
  const microphone = t(app.media.muted ? '开启麦克风' : '静音麦克风')
  const speakers = t(app.media.deafened ? '恢复扬声器' : '静音扬声器')
  return <aside className="sidebar">
    <a href="/" className="brand" onClick={event => { event.preventDefault(); lobby() }}>
      <span className="brand-icon" aria-hidden="true">
        <svg width="36" height="36" viewBox="0 0 40 40"><use href="/meshchat.svg#waveform" /></svg>
      </span><span>MeshChat<small>{t('点对点语音')}</small></span>
    </a>
    <nav aria-label={t('主导航')}><p>{t('工作区')}</p>
      <button aria-current={current('lobby')} onClick={lobby}><LayoutGrid size={18} />{t('语音大厅')}</button>
      {app.room && <button aria-current={current('room')} onClick={room}><DoorOpen size={18} />{t('当前房间')}</button>}
      <button aria-current={current('settings')} onClick={settings}><Settings2 size={18} />{t('设置')}</button>
    </nav>
    {app.room && view !== 'room' && <section className="active-room-card" aria-label={t('当前房间')}>
      <strong>{app.room.name}</strong>
      <div className="active-room-status">
        <StatusDot className="room-status" variant={app.status === 'connected' ? 'success' : 'neutral'}>{t(roomStatusText[app.status])}</StatusDot>
        <span><UsersRound size={14} />{t('{count} 人在线', { count: app.members.length })}</span>
        <span>{app.media.muted ? <MicOff size={14} /> : <Mic size={14} />}{t(app.media.muted ? '已静音' : '麦克风已开')}</span>
      </div>
      <div className="active-room-actions">
        <IconAction className="active-room-toggle" onClick={room} label={t('返回当前房间')}><DoorOpen size={17} /></IconAction>
        <IconAction className="active-room-toggle" disabled={!app.mesh} label={microphone}
          aria-pressed={app.media.muted} onClick={() => void app.setMuted(!app.media.muted).catch(() => {})}>
          {app.media.muted ? <MicOff size={17} /> : <Mic size={17} />}
        </IconAction>
        <IconAction className="active-room-toggle" disabled={!app.mesh} label={speakers}
          aria-pressed={app.media.deafened} onClick={() => app.mesh?.setDeafened(!app.media.deafened)}>
          {app.media.deafened ? <VolumeX size={17} /> : <Volume2 size={17} />}
        </IconAction>
        <IconAction className="active-room-leave" onClick={leave} disabled={app.busy} label={t('退出当前房间')}><LogOut size={17} /></IconAction>
      </div>
    </section>}
  </aside>
}
