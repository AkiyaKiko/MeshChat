import { translate, useI18n } from "./i18n";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AudioLines, CircleAlert, DoorOpen, LayoutGrid, Mic, MicOff, Settings2, UsersRound, X } from "lucide-react";
import { parseRoomId, useMeshChat } from "./state/useMeshChat";
import { useMessageNotifications } from "./state/notifications";
import { Lobby, Footer, type Recent, type SettingsTab } from "./components/Lobby";
import { Admission } from "./components/Admission";
import { Dialog } from "./components/Dialog";
import { Settings } from "./components/Settings";
import { Room } from "./components/Room";
import { ThemeToggle } from "./components/ThemeToggle";
import { LanguagePicker } from "./components/LanguagePicker";
import { roomStatusText } from "./components/connectionLabels";
import "./App.css";

const recentKey = "meshchat.recent";
type Modal = { type: "create" } | { type: "join"; id: string } | { type: "settings"; tab: SettingsTab };

function watchPath(update: () => void) {
  window.addEventListener("popstate", update);
  window.addEventListener("meshchat:navigate", update);
  return () => {
    window.removeEventListener("popstate", update);
    window.removeEventListener("meshchat:navigate", update);
  };
}

function currentPath() { return location.pathname; }

function navigate(path: string, replace = false) {
  if (path === location.pathname) return;
  if (replace) history.replaceState(null, "", path);
  else history.pushState(null, "", path);
  window.dispatchEvent(new Event("meshchat:navigate"));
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
  const path = useSyncExternalStore(watchPath, currentPath);
  const routeId = parseRoomId(path);
  const [selection, setSelection] = useState<Modal | null>(null);
  const [recent, setRecent] = useState(readRecent);
  const [notice, setNotice] = useState("");
  const roomId = app.room?.id;
  const roomName = app.room?.name;
  const shownRoom = app.room && routeId === roomId ? app.room : null;
  const shownRoomName = shownRoom?.name;
  const modal: Modal | null = selection?.type === "settings" || !roomId
    ? selection ?? (routeId ? { type: "join", id: routeId } : null)
    : null;
  const { toasts, dismiss } = useMessageNotifications(app.subscribeMessages,
    id => parseRoomId(currentPath()) === id,
    id => { if (id === roomId) showRoom(id); });
  useEffect(() => {
    if (app.departedRoomId && parseRoomId(currentPath()) === app.departedRoomId) navigate("/", true);
  }, [app.departedRoomId]);
  useEffect(() => {
    if (!roomId || !roomName || app.status !== "connected") return;
    const next = [{ id: roomId, name: roomName, date: Date.now() }, ...readRecent().filter(r => r.id !== roomId)].slice(0, 5);
    try { localStorage.setItem(recentKey, JSON.stringify(next)); } catch { /* browser storage unavailable */ }
  }, [roomId, roomName, app.status]);
  useEffect(() => {
    const onNavigate = () => { setSelection(null); setNotice(""); setRecent(readRecent()); };
    window.addEventListener("popstate", onNavigate);
    return () => window.removeEventListener("popstate", onNavigate);
  }, []);
  useEffect(() => {
    document.title = shownRoomName ? shownRoomName + " · MeshChat" : "MeshChat · " + translate(language, "语音大厅");
    const description = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    if (description) description.content = translate(language, "创建或加入一个临时房间，和朋友实时语音、文字聊天。");
  }, [shownRoomName, language]);
  function showRoom(id: string) {
    navigate("/room/" + id);
    setSelection(null);
    setNotice("");
  }
  const open = (choice: Modal) => { app.clearError(); setNotice(""); setSelection(choice); };
  const close = () => {
    if (modal?.type === "join" && !app.room && routeId) navigate("/", true);
    setSelection(null);
  };
  const onSettings = (tab: SettingsTab) => open({ type: "settings", tab });
  const showLobby = () => {
    navigate("/");
    setSelection(null);
    setNotice("");
    setRecent(readRecent());
  };
  const leaveRoom = () => { void app.leaveRoom().catch(() => {}); };
  const joinRoom = (value: string) => {
    const id = parseRoomId(value);
    if (!id) { setNotice(t("请输入此站点的邀请链接或有效房间 ID。")); return; }
    if (id === roomId) showRoom(id);
    else if (roomId) setNotice(t("请先离开当前房间。"));
    else open({ type: "join", id });
  };
  const blockedRoom = roomId && routeId && routeId !== roomId;
  const error = notice || message(app.error ?? "") || (blockedRoom ? t("请先离开当前房间。") : "");
  return <div className="shell">
    <aside className="sidebar">
      <a href="/" className="brand" onClick={e => { e.preventDefault(); showLobby(); }}>
        <span className="brand-icon"><AudioLines size={23} /></span><span>MeshChat<small>{t("点对点语音")}</small></span>
      </a>
      <nav aria-label={t("主导航")}><p>{t("工作区")}</p>
        <button aria-current={shownRoom ? undefined : "page"} onClick={showLobby}><LayoutGrid size={18} />{t("语音大厅")}</button>
        {shownRoom && <button aria-current="page" onClick={() => document.querySelector("main")?.scrollIntoView()}><DoorOpen size={18} />{t("当前房间")}</button>}
        <button onClick={() => onSettings("audio")}><Settings2 size={18} />{t("偏好设置")}</button>
      </nav>
      {app.room && !shownRoom && <section className="active-room-card" aria-label={t("当前房间")}>
        <strong>{app.room.name}</strong>
        <div className="active-room-status">
          <span className="room-status"><i className={app.status === "connected" ? "online" : ""} />{t(roomStatusText[app.status])}</span>
          <span><UsersRound size={14} />{t("{count} 人在线", { count: app.members.length })}</span>
          <span>{app.media.muted ? <MicOff size={14} /> : <Mic size={14} />}{t(app.media.muted ? "已静音" : "麦克风已开")}</span>
        </div>
        <button className="text-action" onClick={() => showRoom(app.room!.id)}><DoorOpen size={16} />{t("返回当前房间")}</button>
      </section>}
    </aside>
    <div className="shell-body">
      <div className="topbar">
        <div className="breadcrumb"><span>MeshChat</span><i /><strong>{t(shownRoom ? "房间" : "语音大厅")}</strong></div>
        <div className="topbar-actions">
          <LanguagePicker />
          <ThemeToggle />
        </div>
      </div>
      {error && !modal && <div className="banner" role="alert"><CircleAlert size={18} /><span>{error}</span><button aria-label={t("关闭通知")} onClick={() => { app.clearError(); setNotice(""); if (blockedRoom) navigate("/", true); }}><X size={18} /></button></div>}
      {shownRoom ? <Room key={shownRoom.id} app={app} onSettings={onSettings} onLeave={leaveRoom} /> :
        <Lobby settings={app.settings} recent={recent} onCreate={() => roomId ? setNotice(t("请先离开当前房间。")) : open({ type: "create" })}
          onJoin={joinRoom} onSettings={onSettings} onClear={() => { try { localStorage.removeItem(recentKey); } catch { /* unavailable */ } setRecent([]); }} />}
      <Footer />
    </div>
    {modal && <Dialog key={modal.type} title={{ create:t("创建房间"), join:t("加入房间"), settings:t("偏好设置") }[modal.type]} onClose={close} wide={modal.type === "settings"}>
      {error && <div className="inline-feedback" role="alert">{error}</div>}
      {(modal.type === "create" || modal.type === "join") && <Admission key={modal.type === "join" ? modal.id : "create"} app={app} roomId={modal.type === "join" ? modal.id : undefined} onDone={showRoom} />}
      {modal.type === "settings" && <Settings app={app} initialTab={modal.tab} onDone={close} />}
    </Dialog>}
    <aside className="message-toasts" aria-live="polite" aria-label={t("消息通知")}>
      {!shownRoom && toasts.filter(item => item.roomId === roomId).map(item => <div className="message-toast" key={item.id}>
        <button className="toast-message" onClick={() => { dismiss(item.id); showRoom(item.roomId); }}>
          <strong>{item.roomName}</strong><span>{item.username} · {item.preview}</span>
        </button>
        <button className="toast-dismiss" aria-label={t("关闭通知")} onClick={() => dismiss(item.id)}><X size={16} /></button>
      </div>)}
    </aside>
  </div>;
}

export default App;
