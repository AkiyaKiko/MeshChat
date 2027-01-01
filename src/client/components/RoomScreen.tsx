import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize, MonitorUp, Pause, Play, Settings2, Square, Volume2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { pushToast } from '../state/toasts';
import type { MeshChat } from '../state/useMeshChat';
import { Button } from './ui/Button';
import { Dialog } from './Dialog';
import { RoomChatDrawer } from './RoomChatDrawer';

type Share = { id: string; name: string; stream: MediaStream; local: boolean };

function ScreenTile({ share, paused, toggle, single, volume, setVolume, deafened }: {
  share: Share; paused: boolean; toggle(): void; single: boolean; volume: number; setVolume(value: number): void; deafened: boolean;
}) {
  const { t } = useI18n();
  const container = useRef<HTMLElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    element.srcObject = share.stream;
    const play = () => { void element.play().then(() => setBlocked(false)).catch(error => {
      if (error instanceof DOMException && error.name === 'NotAllowedError') setBlocked(true);
    }); };
    element.addEventListener('loadeddata', play);
    return () => { element.removeEventListener('loadeddata', play); element.srcObject = null; };
  }, [share.stream, paused]);

  function fullscreen() {
    const view = container.current;
    const element = video.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    const unavailable = () => pushToast({ type: 'info', title: t('此浏览器无法进入全屏播放。') });
    if (document.fullscreenElement === view) { void document.exitFullscreen().catch(unavailable); return; }
    if (!view || !element) return;
    if (document.fullscreenEnabled && view.requestFullscreen) void view.requestFullscreen().catch(unavailable);
    else if (element.webkitEnterFullscreen) {
      try { element.webkitEnterFullscreen(); } catch { unavailable(); }
    } else unavailable();
  }

  return <section className="shared-screen-tile" ref={container} aria-label={t('{name} 的共享画面', { name: share.name })}>
    <div className="shared-screen-video">
      {paused ? <p>{t('已暂停接收共享画面')}</p> : <>
        <video ref={node => {
          video.current = node;
          if (node) node.volume = volume / 100;
        }} autoPlay playsInline muted={share.local || deafened || volume === 0} onPause={event => {
          const element = event.currentTarget as HTMLVideoElement & { webkitDisplayingFullscreen?: boolean };
          if (element.webkitDisplayingFullscreen) toggle();
        }} />
        {blocked && <Button className="shared-screen-play" size="small" onClick={() => {
          void video.current?.play().then(() => setBlocked(false)).catch(() => {});
        }}><Play size={15} />{t('开始播放共享画面')}</Button>}
      </>}
    </div>
    <div className="shared-screen-controls">
      <strong>{share.name}</strong>
      <Button type="button" size="icon" variant="ghost" aria-label={t(paused ? '继续接收画面' : '暂停接收画面')} onClick={toggle}>
        {paused ? <Play size={16} /> : <Pause size={16} />}
      </Button>
      {!share.local && <label className="shared-screen-volume"><Volume2 size={16} />
        <input type="range" min={0} max={100} value={volume} aria-label={t('共享播放音量')}
          onChange={event => setVolume(event.currentTarget.valueAsNumber)} /></label>}
      {single && !paused && <Button type="button" size="icon" variant="ghost" aria-label={t('全屏播放共享画面')} onClick={fullscreen}><Maximize size={16} /></Button>}
    </div>
  </section>;
}

function ScreenViews({ mesh, shares, deafened }: {
  mesh: MeshChat['mesh']; shares: Share[]; deafened: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [selection, select] = useState('');
  const [paused, setPaused] = useState<ReadonlySet<string>>(new Set());
  const [volumes, setVolumes] = useState<Record<string, number>>({});
  const selected = shares.find(share => share.id === selection);
  const views = selected ? [selected] : shares;
  const subscriptions = JSON.stringify(open ? views.filter(share => !share.local && !paused.has(share.id)).map(share => share.id) : []);
  useLayoutEffect(() => () => mesh?.watchScreens([]), [mesh]);
  useLayoutEffect(() => { mesh?.watchScreens(JSON.parse(subscriptions) as string[]); }, [mesh, subscriptions]);
  const announcement = t('{name} 正在共享画面', { name: shares.map(share => share.name).join(', ') });

  return <>
    <button className="room-screen-notice" type="button" title={announcement} onClick={() => setOpen(true)}>
      <MonitorUp size={15} /><span>{announcement}</span>
    </button>
    {createPortal(<RoomChatDrawer compact={false} screen open={open} setOpen={setOpen}>
    <div className="shared-screen-panel">
      <div className="shared-screen-heading"><h2>{t('屏幕共享')}</h2>
        <label>{t('观看画面')}<select value={selected?.id ?? ''} onChange={event => select(event.currentTarget.value)}>
          <option value="">{t('全部共享画面')}</option>
          {shares.map(share => <option key={share.id} value={share.id}>{share.name}</option>)}
        </select></label>
      </div>
      {open && <div className="shared-screen-grid" data-single={Boolean(selected)}>
        {views.map(share => <ScreenTile key={share.id} share={share} paused={paused.has(share.id)} single={Boolean(selected)} deafened={deafened}
          volume={volumes[share.id] ?? 100} setVolume={value => setVolumes(current => ({ ...current, [share.id]: value }))}
          toggle={() => setPaused(current => {
            const next = new Set(current);
            if (next.has(share.id)) next.delete(share.id); else next.add(share.id);
            return next;
          })} />)}
      </div>}
    </div>
    </RoomChatDrawer>, document.body)}
  </>;
}

export function RoomScreen({ app, onSettings }: { app: MeshChat; onSettings(): void }) {
  const { t } = useI18n();
  const [warning, setWarning] = useState(false);
  const [starting, setStarting] = useState(false);
  const mesh = app.mesh;
  const local = app.media.screens?.local;
  const remote = app.media.screens?.remote;
  const shares = app.members.flatMap(member => {
    const mine = app.selfId === member.participantId;
    const stream = mine ? local : remote?.[member.participantId];
    return stream ? [{ id: member.participantId, name: member.username, local: mine, stream }] : [];
  });
  const canStart = typeof navigator.mediaDevices?.getDisplayMedia === 'function';
  const hasShares = shares.length > 0;

  async function start() {
    const active = app.mesh;
    if (!active || starting) return;
    setWarning(false);
    setStarting(true);
    try {
      const result = await active.startScreenShare();
      if (result?.audioMissing) pushToast({ type: 'info', title: t('当前来源只提供画面，本次共享没有桌面音频。') });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'NotAllowedError')) {
        pushToast({ type: 'error', title: t('无法启动屏幕共享，请检查浏览器和系统权限。') });
      }
    } finally { setStarting(false); }
  }

  return <>
    <Button type="button" size="small" variant={local ? 'primary' : 'secondary'} disabled={!mesh || starting || (!canStart && !local)}
      title={!canStart && !local ? t('此浏览器无法发起屏幕共享。') : undefined}
      onClick={() => { if (local) mesh?.stopScreenShare(); else setWarning(true); }}>
      {local ? <Square size={16} /> : <MonitorUp size={16} />}{t(local ? '停止共享' : '共享屏幕')}
    </Button>
    {hasShares && <ScreenViews mesh={mesh} shares={shares} deafened={app.media.deafened} />}
    {warning && <Dialog title={t('共享屏幕')} onClose={() => setWarning(false)}>
      <div className="form-stack">
        <p>{t('每位观看者都会占用一份上行带宽。建议房间人数控制在 5 人以内。')}</p>
        {app.members.length > 5 && <p className="form-note">{t('当前房间已超过 5 人，画面共享可能大量占用上传带宽。')}</p>}
        <p className="form-note">{t('浏览器会让你选择要共享的屏幕、窗口、标签页或其他可用来源。')}</p>
        <div className="form-actions">
          <Button type="button" variant="secondary" onClick={() => { setWarning(false); onSettings(); }}><Settings2 size={16} />{t('共享设置')}</Button>
          <Button type="button" onClick={() => void start()}>{t('选择共享来源')}</Button>
        </div>
      </div>
    </Dialog>}
  </>;
}
