import { Input } from './komponents/input'
import { StatusDot } from './komponents/status-dot'
import { motionProps } from '../lib/komponents-motion'
import { useI18n } from "../i18n";
import { useEffect, useState } from "react";
import { Activity, AudioLines, Check, Copy, Crown, Headphones, HeadphoneOff, LockKeyhole, LogOut, Mic, MicOff, Settings2, SignalLow, UsersRound, Volume2 } from "lucide-react";
import type { MeshChat, Member } from "../state/useMeshChat";
import { Button } from "./ui/Button";
import { Dialog } from "./Dialog";
import type { SettingsTab } from "../state/navigation";
import { qualityName, roomStatusText, routeName, rtcStateName } from "./connectionLabels";
import { isMemberSpeaking, speakingFirst } from './memberDisplay';
import { ChatPanel } from './ChatPanel';

function Participant({ person, app, owner, onInspect }: { person: Member; app: MeshChat; owner: boolean; onInspect(): void }) {
  const { t } = useI18n();
  const mine = person.participantId === app.selfId;
  const stats = app.media.peers[person.participantId];
  const speaking = isMemberSpeaking(person.participantId, app.selfId, app.media);
  const muted = mine ? app.media.muted : person.muted;
  const weak = !mine && stats?.quality === "weak";
  return <button className={"member-card" + (speaking ? " speaking" : "") + (weak ? " weak-connection" : "") + (muted ? " muted" : "")}
    onClick={onInspect} aria-label={t("成员详情 {name}", { name: person.username })} aria-description={weak ? t("连接较弱") : undefined}>
    <div className="member-top"><span>{owner && <Crown aria-label={t("房主")} size={16} />}</span>{muted ? <MicOff size={16} aria-label={t("已静音")} /> : <Mic size={16} aria-label={t("麦克风已开")} />}</div>
    <div className="member-avatar">{Array.from(person.username)[0]}{weak && <SignalLow className="weak-signal" size={16} aria-hidden="true" />}</div><strong>{person.username}{mine && <small>{t("你")}</small>}</strong>
    <span className="member-route">{mine ? t("本机") : t(routeName[stats?.route ?? "Connecting"])}</span>
    {weak && <span className="weak-label">{t("连接较弱")}</span>}
  </button>;
}

function Details({ app, person }: { app: MeshChat; person: Member }) {
  const { t } = useI18n();
  const peer = app.media.peers[person.participantId];
  const mine = person.participantId === app.selfId;
  const [confirmKick, setConfirmKick] = useState(false);
  const [volume, setVolume] = useState(() => app.mesh?.peerVolume(person.participantId) ?? 1);
  const val = (v: number | undefined, unit: string) => v === undefined ? "—" : v.toFixed(1) + " " + unit;
  return <div className="form-stack"><p className="join-summary"><strong>{person.username}</strong>{mine ? t("本机") : t(routeName[peer?.route ?? "Connecting"])}</p>
    {!mine && <><label className="range-row"><span><Volume2 size={16} />{t("成员音量")}<small>{Math.round(volume * 100)}%</small></span><input type="range" min="0" max="100" value={Math.round(volume * 100)} onChange={e => { const v = Number(e.target.value) / 100; setVolume(v); app.mesh?.setPeerVolume(person.participantId,v); }} /></label>
      <dl className="stat-list">{Object.entries({
        [t("网络状态")]: t(qualityName[peer?.quality ?? "unknown"]),
        [t("连接状态")]: t(rtcStateName[peer?.connectionState ?? "connecting"]), [t("ICE 状态")]: peer ? t(rtcStateName[peer.iceState]) : "—",
        [t("传输协议")]: peer?.protocol ?? "—", [t("往返延迟")]: val(peer?.rttMs,"ms"),
        [t("丢包率")]: val(peer?.lossPercent,"%"), [t("抖动")]: val(peer?.jitterMs,"ms"),
        [t("实际发送码率")]: val(peer?.bitrateKbps,"kbps"), [t("最大允许码率")]: val(peer?.bitrateLimitKbps,"kbps"), [t("可用上行")]: val(peer?.outgoingKbps,"kbps"),
        [t("IPv4 本地候选")]: peer?.ipv4Candidates ?? "—", [t("IPv6 本地候选")]: peer?.ipv6Candidates ?? "—",
      }).map(([k,v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {app.room?.ownerId === app.selfId && <Button variant="danger" onClick={() => { if (confirmKick) void app.kick(person.participantId).catch(() => {}); else setConfirmKick(true); }}>{confirmKick ? t("确认移出此成员") : t("移出房间")}</Button>}</>}
    {mine && <p className="form-note">{t("点击其他成员可查看两人之间实际使用的连接路径与音频质量。")}</p>}
  </div>;
}

function Management({ app, onDone }: { app: MeshChat; onDone(): void }) {
  const { t } = useI18n();
  const [name, setName] = useState(app.members.find(p => p.participantId === app.selfId)?.username ?? "");
  const [password, setPassword] = useState("");
  const [confirmClose, setConfirmClose] = useState(false);
  const [note, setNote] = useState("");
  const owner = app.room?.ownerId === app.selfId;
  return <div className="form-stack">
    <form onSubmit={async e => { e.preventDefault(); try { await app.rename(name.trim()); onDone(); } catch { /* shown in dialog */ } }}><label>{t("我的房间昵称")}<div className="input-action"><Input required value={name} maxLength={24} onChange={e => setName(e.target.value)} /><Button variant="secondary">{t("修改昵称")}</Button></div></label></form>
    {owner && <><div className="management-line"><span><strong>{t("锁定房间")}</strong><small>{t("锁定后暂停新成员加入。")}</small></span><Button variant="secondary" onClick={() => void app.setLocked(!app.room?.locked).catch(() => {})}>{app.room?.locked ? t("解除锁定") : t("锁定")}</Button></div>
      <form onSubmit={async e => { e.preventDefault(); try { await app.changePassword(password); setPassword(""); setNote(t("已提交密码更改。")); } catch { /* shown in dialog */ } }}><label>{t("更改房间密码")}<div className="input-action"><Input type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} maxLength={128} placeholder={t("留空可移除密码")} /><Button variant="secondary">{t("更新密码")}</Button></div></label></form>
      {note && <p className="form-note" role="status">{note}</p>}
      <div className="management-line"><span><strong>{t("关闭此房间")}</strong><small>{t("所有成员将断开，邀请链接失效。")}</small></span><Button variant="danger" onClick={() => { if (confirmClose) void app.closeRoom().catch(() => {}); else setConfirmClose(true); }}>{confirmClose ? t("确认关闭") : t("关闭房间")}</Button></div></>}
  </div>;
}

export function Room({ app, onSettings, onLeave }: { app: MeshChat; onSettings(tab: SettingsTab): void; onLeave(): void }) {
  const { t } = useI18n();
  const room = app.room!;
  const [copied,setCopied] = useState(false);
  const [invite,setInvite] = useState("");
  const [manage,setManage] = useState(false);
  const [selected,setSelected] = useState("");
  const [ptt,setPtt] = useState(false);
  const participant = app.members.find(p => p.participantId === selected);
  const mesh = app.mesh;
  const pttEnabled = app.settings.pushToTalk;
  const sorted = speakingFirst(app.members, app.selfId, app.media);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2200);
    return () => clearTimeout(timer);
  }, [copied]);
  useEffect(() => {
    if (!pttEnabled || !mesh) return;
    function release() { mesh?.setPushActive(false); setPtt(false); }
    function key(e: KeyboardEvent) {
      if (e.code !== "Space" || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.type === "keyup") { release(); return; }
      if (document.querySelector("dialog[open]") || (e.target instanceof HTMLElement && e.target.closest("input,textarea,select,button,[contenteditable=true]"))) return;
      e.preventDefault(); mesh?.setPushActive(true); setPtt(true);
    }
    window.addEventListener("keydown",key); window.addEventListener("keyup",key); window.addEventListener("blur",release);
    return () => { window.removeEventListener("keydown",key); window.removeEventListener("keyup",key); window.removeEventListener("blur",release); mesh.setPushActive(false); };
  }, [mesh,pttEnabled]);
  async function copy() {
    try { const url = await app.inviteLink(); try { await navigator.clipboard.writeText(url); setCopied(true); } catch { setInvite(url); } } catch { /* API displays the error */ }
  }
  return <main className="main room-view" {...motionProps({ motion: "fade", motionDuration: 160 })}><div className="room-heading"><h1>{room.name}</h1>
    <div className="room-actions"><Button variant="secondary" onClick={() => setManage(true)}><Settings2 size={16} />{t("房间设置")}</Button><Button onClick={copy}>{copied ? <Check size={16} /> : <Copy size={16} />}{copied ? t("已复制") : t("复制邀请链接")}</Button></div></div>
    <div className="room-layout"><section className="stage panel"><div className="panel-head"><h2><AudioLines />{t("语音空间")}</h2>
      <div className="voice-status">
        <StatusDot className="room-status" variant={app.status === "connected" ? "success" : "neutral"}>{t(roomStatusText[app.status])}</StatusDot>
        <span aria-label={t("{count} 人在线，最多 {max} 人", { count: app.members.length, max: room.maxMembers })}>
          <UsersRound size={15} aria-hidden="true" />{app.members.length} / {room.maxMembers}</span>
        {room.locked && <span role="img" aria-label={t("已锁定")} title={t("已锁定")}><LockKeyhole size={14} /></span>}
      </div></div>
      <div className="member-grid"><div className="member-tiles">{sorted.map(person => <Participant key={person.participantId} person={person} app={app} owner={person.participantId === room.ownerId} onInspect={() => setSelected(person.participantId)} />)}</div>
      {app.media.relayRequests.map(id => <div key={id} className="relay-request"><p>{t("与 {name} 的直连未成功。允许此连接使用 TURN 中继？", { name: app.members.find(m => m.participantId === id)?.username ?? t("成员") })}</p><Button size="small" onClick={() => mesh?.allowRelay(id)}>{t("允许中继")}</Button><Button size="small" variant="secondary" onClick={() => mesh?.denyRelay(id)}>{t("仅使用直连")}</Button></div>)}</div>
      <div className="voice-controls"><Button size="small" variant="secondary" onClick={() => void app.setMuted(!app.media.muted).catch(() => {})}>{app.media.muted ? <MicOff /> : <Mic />}{app.media.muted ? t("开启麦克风") : t("静音")}</Button><Button size="small" variant="secondary" onClick={() => mesh?.setDeafened(!app.media.deafened)}>{app.media.deafened ? <HeadphoneOff /> : <Headphones />}{app.media.deafened ? t("开启听筒") : t("关闭听筒")}</Button>
        {pttEnabled && <Button size="small" variant={ptt ? "primary":"secondary"} onKeyDown={e => { if (e.code === "Space" || e.code === "Enter") { e.preventDefault(); mesh?.setPushActive(true); setPtt(true); } }} onKeyUp={() => { mesh?.setPushActive(false); setPtt(false); }} onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); mesh?.setPushActive(true); setPtt(true); }} onLostPointerCapture={() => { mesh?.setPushActive(false); setPtt(false); }} onBlur={() => { mesh?.setPushActive(false); setPtt(false); }}>{ptt ? t("正在发言") : t("按住说话")}</Button>}
        <Button size="icon" variant="ghost" aria-label={t("音频设置")} onClick={() => onSettings("audio")}><Settings2 /></Button>
        <Button size="small" variant="danger" onClick={onLeave}><LogOut />{t("离开房间")}</Button></div>
    </section><ChatPanel app={app} /></div>
    <p className="room-note"><Activity size={15} />{t("点击成员可查看连接诊断或调节音量。")}</p>
    {manage && <Dialog title={t("房间设置")} onClose={() => setManage(false)}><Management app={app} onDone={() => setManage(false)} /></Dialog>}
    {participant && <Dialog title={t("成员详情")} onClose={() => setSelected("")}><Details key={participant.participantId} app={app} person={participant} /></Dialog>}
    {invite && <Dialog title={t("房间邀请链接")} onClose={() => setInvite("")}><label>{t("复制以下链接")}<Input readOnly value={invite} onFocus={e => e.target.select()} /></label></Dialog>}
  </main>;
}
