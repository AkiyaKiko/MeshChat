import { useI18n } from "../i18n";
import { AudioLines, Cable, ChevronRight, Clock3, Headphones, History, Link2, LogIn, Plus, Radio, Settings2, ShieldCheck, SlidersHorizontal, Waypoints } from "lucide-react";
import { useState } from "react";
import { Button } from "./ui/Button";
import { MeshArt } from "./MeshArt";
import type { MeshSettings } from "../rtc/types";
import { policyName } from "./connectionLabels";

export type SettingsTab = "audio" | "network" | "notifications" | "privacy";
export type Recent = { id: string; name: string; date: number };

type Props = {
  settings: MeshSettings; recent: Recent[];
  onCreate(): void; onJoin(value: string): void; onSettings(tab: SettingsTab): void; onClear(): void;
};
export function Lobby({ settings, recent, onCreate, onJoin, onSettings, onClear }: Props) {
  const { t, language } = useI18n();
  const [invite, setInvite] = useState("");
  return <main className="main lobby">
    <header className="page-heading"><div className="heading-line"><span className="heading-rule" /><span>{t("房间工作台")}</span></div>
      <h1>{t("语音大厅")}<span className="heading-period">.</span></h1><p>{t("创建或加入一个临时房间，和朋友实时语音、文字聊天。")}</p></header>
    <section className="action-grid" aria-label={t("房间入口")}>
      <article className="create-card">
        <div className="art-grid" aria-hidden="true" /><MeshArt />
        <div className="create-content"><span className="tile-icon dark-tile"><AudioLines /></span><h2>{t("创建语音房间")}</h2>
          <p>{t("设置房间名称，通过链接邀请朋友。")}<br />{t("每个房间最多容纳 20 人。")}</p>
          <Button variant="lime" onClick={onCreate}><Plus size={18} />{t("创建房间")}</Button></div>
        <span aria-hidden="true" className="art-cross" />
      </article>
      <article className="join-card"><span className="tile-icon"><Link2 /></span>
        <h2>{t("加入已有房间")}</h2><p>{t("输入朋友分享的邀请链接或房间 ID。")}</p>
        <form onSubmit={e => { e.preventDefault(); onJoin(invite.trim()); }}>
          <div className="link-input"><Link2 size={17} /><input aria-label={t("邀请链接或房间 ID")} placeholder={t("粘贴邀请链接或房间 ID")} value={invite} onChange={e => setInvite(e.target.value)} required maxLength={600} /></div>
          <Button variant="secondary"><LogIn size={17} />{t("加入房间")}</Button>
        </form>
      </article>
    </section>
    <div className="detail-grid">
      <section className="detail-section"><div className="section-head"><h2><History />{t("最近访问")}</h2>{recent.length > 0 && <button className="text-action" onClick={onClear}>{t("清除记录")}</button>}</div>
        <div className="recent-panel">{recent.length === 0 ? <div className="empty-recent"><div className="empty-icon"><Clock3 /></div><h3>{t("还没有访问过房间")}</h3><p>{t("加入过的房间会出现在此浏览器中。")}</p></div> : <ul>{recent.map(item => <li key={item.id}><button className="recent-entry" onClick={() => onJoin(item.id)}><span className="small-tile"><Radio /></span><span><strong>{item.name}</strong><small>{new Date(item.date).toLocaleString(language, { month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit" })}</small></span><ChevronRight size={16} /></button></li>)}</ul>}</div>
      </section>
      <section className="detail-section"><div className="section-head"><h2><SlidersHorizontal />{t("设备与连接")}</h2><button className="text-action" onClick={() => onSettings("audio")}><Settings2 size={14} />{t("设置")}</button></div>
        <div className="equipment-panel">
          <button onClick={() => onSettings("audio")}><span className="small-tile"><Headphones /></span><strong>{t("音频设备")}</strong><span>{t("检查与调节")}</span><ChevronRight /></button>
          <button onClick={() => onSettings("network")}><span className="small-tile"><Waypoints /></span><strong>{t("连接策略")}</strong><span>{t(policyName[settings.relayPolicy])}</span><ChevronRight /></button>
          <button onClick={() => onSettings("privacy")}><span className="small-tile"><ShieldCheck /></span><strong>{t("历史同步")}</strong><span>{settings.shareHistory ? t("允许共享") : t("已关闭共享")}</span><ChevronRight /></button>
        </div>
      </section>
    </div>
  </main>;
}

export function Footer() {
  return <footer className="footer"><span><Cable size={15} /> MeshChat</span><span>WebRTC <i /> Cloudflare Workers</span></footer>;
}
