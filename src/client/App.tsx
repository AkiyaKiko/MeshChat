import { translate, useI18n } from "./i18n";
import { useEffect, useState } from "react";
import { AudioLines, CircleAlert, DoorOpen, LayoutGrid, LogOut, Settings2, UserRound, X } from "lucide-react";
import { parseRoomId, useMeshChat } from "./state/useMeshChat";
import { Lobby, Footer, type Recent, type SettingsTab } from "./components/Lobby";
import { Admission } from "./components/Admission";
import { Dialog } from "./components/Dialog";
import { Settings } from "./components/Settings";
import { Room } from "./components/Room";
import { ThemeToggle } from "./components/ThemeToggle";
import { LanguagePicker } from "./components/LanguagePicker";
import { Button } from "./components/ui/Button";
import "./App.css";

const recentKey = "meshchat.recent";
type Modal = { type: "create" | "session" } | { type: "join"; id: string } | { type: "settings"; tab: SettingsTab };

function invitation(): Modal | null {
  const id = parseRoomId(location.pathname);
  return id ? { type: "join", id } : null;
}

function readRecent(): Recent[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(recentKey) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.filter(item => item && typeof item.id === "string" && typeof item.name === "string" && Number.isFinite(item.date)).slice(0, 5);
  } catch { return []; }
}

function App() {
  const { t, language, message } = useI18n();
  const app = useMeshChat();
  const [modal, setModal] = useState<Modal | null>(invitation);
  const [recent, setRecent] = useState(readRecent);
  const [notice, setNotice] = useState("");
  const roomId = app.room?.id;
  const roomName = app.room?.name;
  useEffect(() => {
    if (!roomId || !roomName || app.status !== "connected") return;
    const next = [{ id: roomId, name: roomName, date: Date.now() }, ...readRecent().filter(r => r.id !== roomId)].slice(0, 5);
    try { localStorage.setItem(recentKey, JSON.stringify(next)); } catch { /* browser storage unavailable */ }
  }, [roomId, roomName, app.status]);
  useEffect(() => {
    const onNavigate = () => { setModal(invitation()); setRecent(readRecent()); };
    window.addEventListener("popstate", onNavigate);
    return () => window.removeEventListener("popstate", onNavigate);
  }, []);
  useEffect(() => {
    document.title = roomName ? roomName + " · MeshChat" : "MeshChat · " + translate(language, "语音大厅");
    const description = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    if (description) description.content = translate(language, "创建或加入一个临时房间，和朋友实时语音、文字聊天。");
  }, [roomName, language]);
  const open = (choice: Modal) => { app.clearError(); setNotice(""); setModal(choice); };
  const close = () => {
    if (modal?.type === "join" && !app.room && parseRoomId(location.pathname)) history.replaceState(null, "", "/");
    setModal(null);
  };
  const onSettings = (tab: SettingsTab) => open({ type: "settings", tab });
  const showLobby = async () => {
    if (app.room) await app.leaveRoom().catch(() => {});
    history.replaceState(null, "", "/"); setModal(null); setRecent(readRecent());
  };
  const error = message(notice || app.error || "");
  const roomActive = app.status !== "idle" && app.room;
  return <div className="shell">
    <aside className="sidebar">
      <a href="/" className="brand" onClick={e => { e.preventDefault(); if (!app.room) void showLobby(); }}>
        <span className="brand-icon"><AudioLines size={23} /></span><span>MeshChat<small>{t("点对点语音")}</small></span>
      </a>
      <nav aria-label={t("主导航")}><p>{t("工作区")}</p>
        <button aria-current={roomActive ? undefined : "page"} onClick={() => void showLobby()}><LayoutGrid size={18} />{t("语音大厅")}</button>
        {roomActive && <button aria-current="page" onClick={() => document.querySelector("main")?.scrollIntoView()}><DoorOpen size={18} />{t("当前房间")}</button>}
        <button onClick={() => onSettings("audio")}><Settings2 size={18} />{t("偏好设置")}</button>
      </nav>
      <div className="side-bottom"><span className="side-caption">{t("你的身份")}</span>
        <button className="identity" onClick={() => open({ type: "session" })}>
          <span className="identity-icon"><UserRound size={17} /></span><span>{app.session ? t("临时会话") : t("访客")}<small>{app.session ? t("已登录") : t("点击登录")}</small></span>
        </button>
      </div>
    </aside>
    <div className="shell-body">
      <div className="topbar">
        <div className="breadcrumb"><span>MeshChat</span><i />{roomActive ? <strong>{t("房间")}</strong> : <strong>{t("语音大厅")}</strong>}</div>
        <div className="topbar-actions">
          <LanguagePicker />
          <ThemeToggle />
          <button className="session-chip" onClick={() => open({ type: "session" })}><i className={app.session ? "online" : ""} />{app.session ? t("会话已开启") : t("访客模式")}</button>
        </div>
      </div>
      {error && !modal && <div className="banner" role="alert"><CircleAlert size={18} /><span>{error}</span><button aria-label={t("关闭通知")} onClick={() => { app.clearError(); setNotice(""); }}><X size={18} /></button></div>}
      {roomActive ? <Room key={roomActive.id} app={app} onSettings={onSettings} onLeave={() => void showLobby()} /> :
        <Lobby settings={app.settings} recent={recent} onCreate={() => open({ type: "create" })}
          onJoin={value => {
            const id = parseRoomId(value);
            if (id) open({ type: "join", id }); else setNotice("请输入此站点的邀请链接或有效房间 ID。");
          }} onSettings={onSettings} onClear={() => { try { localStorage.removeItem(recentKey); } catch { /* unavailable */ } setRecent([]); }} />}
      <Footer />
    </div>
    {modal && <Dialog key={modal.type} title={{ create:t("创建房间"), join:t("加入房间"), settings:t("偏好设置"), session:t("临时会话") }[modal.type]} onClose={close} wide={modal.type === "settings"}>
      {error && <div className="inline-feedback" role="alert">{error}</div>}
      {(modal.type === "create" || modal.type === "join") && <Admission key={modal.type === "join" ? modal.id : "create"} app={app} roomId={modal.type === "join" ? modal.id : undefined} onDone={() => setModal(null)} />}
      {modal.type === "settings" && <Settings app={app} initialTab={modal.tab} onDone={close} />}
      {modal.type === "session" && <div className="form-stack">
        <p className="muted-text">{app.session ? t("临时身份有效期至 {time}。", { time: new Date(app.session.expiresAt).toLocaleString(language) }) : t("开启临时身份后即可创建和加入语音房间。")}</p>
        <Button disabled={app.busy} variant={app.session ? "danger" : "primary"} onClick={async () => {
          try { if (app.session) { await app.logout(); setRecent(readRecent()); } else await app.login(); close(); } catch { /* Leave the dialog open with the error. */ }
        }}>{app.session ? <><LogOut size={17} />{t("退出登录")}</> : t("开始临时会话")}</Button>
      </div>}
    </Dialog>}
  </div>;
}

export default App;
