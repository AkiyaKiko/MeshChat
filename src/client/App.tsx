import { translate, useI18n } from "./i18n";
import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState } from "react";
import { parseRoomId, useMeshChat } from "./state/useMeshChat";
import { useMessageNotifications } from "./state/notifications";
import { currentPath, navigate, settingsTab, usePath, type SettingsTab } from "./state/navigation";
import { pushToast } from "./state/toasts";
import { enableDebug, logger } from "./state/debug";
import { useOnline } from "./state/pwa";
import { rememberRecent } from "./state/recentRooms";
import { Lobby, Footer } from "./components/Lobby";
import { Admission } from "./components/Admission";
import { Dialog } from "./components/Dialog";
import { ThemeToggle } from "./components/ThemeToggle";
import { LanguagePicker } from "./components/LanguagePicker";
import { WorkspaceSidebar } from "./components/WorkspaceSidebar";
import { ToastHost } from "./components/ToastHost";
import { PwaControls } from "./components/PwaControls";
import { DebugControls } from "./components/DebugConsole";
import { CaptionOverlay } from "./components/CaptionOverlay";
import { useCompactRoom } from "./components/useCompactRoom";
import { Button } from "./components/ui/Button";
import "./App.css";

const Room = lazy(() => import("./components/Room").then(module => ({ default: module.Room })));
const Settings = lazy(() => import("./components/Settings").then(module => ({ default: module.Settings })));
type AdmissionIntent = { type: "create" } | { type: "join"; id: string };
type Confirmation = { roomId: string; roomName: string; target?: string; action?: () => Promise<string> };

function App() {
  const { t, language, message } = useI18n();
  const app = useMeshChat();
  const compactRoom = useCompactRoom();
  const [captionDock, setCaptionDock] = useState<{ roomId: string; visible: boolean } | null>(null);
  const { error: appError, clearError } = app;
  const online = useOnline();
  const path = usePath();
  const routeId = parseRoomId(path);
  const roomId = app.room?.id;
  const roomName = app.room?.name;
  const [safePath, setSafePath] = useState("/");
  if ((!routeId || routeId === roomId) && safePath !== path) setSafePath(path);
  const viewPath = routeId && routeId !== roomId ? safePath : path;
  const tab = settingsTab(viewPath);
  const shownRoom = app.room && parseRoomId(viewPath) === roomId ? app.room : null;
  const view = tab ? "settings" : shownRoom ? "room" : "lobby";
  const shownRoomName = shownRoom?.name;
  const [selection, setSelection] = useState<AdmissionIntent | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [working, setWorking] = useState(false);
  const operation = useRef(false);
  const previous = useRef<{ id: string; name: string } | null>(null);
  const admission = selection ?? (!app.restoring && routeId && routeId !== roomId && routeId !== app.departedRoomId ? { type: "join" as const, id: routeId } : null);

  function move(path: string) {
    setSelection(null);
    setConfirmation(null);
    navigate(path);
  }
  function showRoom(id: string) { move("/room/" + id); }
  function onSettings(tab: SettingsTab) { move("/settings/" + tab); }
  function open(choice: AdmissionIntent) { app.clearError(); setSelection(choice); }
  function joinRoom(value: string) {
    const id = parseRoomId(value);
    if (!id) { pushToast({ type: "error", title: t("请输入此站点的邀请链接或有效房间 ID。") }); return; }
    if (id === roomId) showRoom(id);
    else open({ type: "join", id });
  }

  useMessageNotifications(app.subscribeMessages, roomId, shownRoom?.id, id => { if (id === roomId) showRoom(id); });

  const reportError = useEffectEvent((error: string) => {
    const room = previous.current;
    pushToast({
      key: "app-error:" + error,
      type: error === "增强降噪不可用，详情见音频设置。" ? "warning" : "error", title: message(error),
      action: room ? { label: t("重新加入 {name}", { name: room.name }), run: () => joinRoom(room.id) } : undefined,
    });
    previous.current = null;
  });
  useEffect(() => {
    if (appError) {
      reportError(appError);
      clearError();
    }
  }, [appError, clearError]);
  useEffect(() => {
    enableDebug(app.settings.debugMode);
    if (!app.settings.debugMode) return;
    logger.info("app", "Application diagnostics enabled");
    const error = () => logger.error("app", "Uncaught browser error");
    const rejection = () => logger.error("app", "Unhandled promise rejection");
    window.addEventListener("error", error);
    window.addEventListener("unhandledrejection", rejection);
    return () => { window.removeEventListener("error", error); window.removeEventListener("unhandledrejection", rejection); };
  }, [app.settings.debugMode]);
  useEffect(() => { logger.info("app", "View changed", { view }); }, [view]);
  useEffect(() => {
    if (app.departedRoomId && parseRoomId(currentPath()) === app.departedRoomId) navigate("/", true);
  }, [app.departedRoomId]);
  useEffect(() => {
    if (!roomId || !roomName || app.status !== "connected") return;
    rememberRecent(roomId, roomName);
  }, [roomId, roomName, app.status]);
  useEffect(() => {
    const onNavigate = () => { setSelection(null); setConfirmation(null); };
    window.addEventListener("popstate", onNavigate);
    return () => window.removeEventListener("popstate", onNavigate);
  }, []);
  useEffect(() => {
    document.title = shownRoomName ? shownRoomName + " · MeshChat" : "MeshChat · " + translate(language, tab ? "设置" : "语音大厅");
    const description = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    if (description) description.content = translate(language, "创建或加入一个临时房间，和朋友实时语音、文字聊天。");
  }, [shownRoomName, tab, language]);

  async function complete(action: Confirmation) {
    if (operation.current) return;
    operation.current = true;
    setWorking(true);
    try {
      if (action.roomId && action.roomId === roomId) {
        if (action.action) previous.current = { id: action.roomId, name: action.roomName };
        await app.leaveRoom(action.roomId);
      }
      if (action.action) {
        const id = await action.action();
        previous.current = null;
        showRoom(id);
        if (action.roomId) pushToast({ type: "success", title: t("已切换房间。") });
      } else pushToast({ type: "success", title: t("已退出房间。") });
    } catch { /* RoomClient publishes the operation failure once. */ }
    finally { setConfirmation(null); setWorking(false); operation.current = false; }
  }
  function submit(target: string, action: () => Promise<string>) {
    if (operation.current || confirmation || app.busy || app.restoring) return;
    const next = { roomId: roomId ?? "", roomName: roomName ?? "", target, action };
    if (roomId) {
      logger.info("room", "Room switch requested");
      setConfirmation(next);
    } else void complete(next);
  }
  function closeAdmission() {
    if (operation.current) return;
    if (routeId && routeId !== roomId) navigate(viewPath, true);
    setSelection(null);
  }
  const leave = () => { if (roomId) void complete({ roomId, roomName: roomName ?? "" }); };
  return <div className={shownRoom ? "shell in-room" : "shell"}>
    <WorkspaceSidebar app={app} view={view} lobby={() => move("/")}
      room={() => { if (roomId) showRoom(roomId); }} settings={() => onSettings("audio")}
      leave={() => { if (roomId) setConfirmation({ roomId, roomName: roomName ?? "" }); }} />
    <div className="shell-body">
      <div className="topbar">
        <div className="breadcrumb"><span>MeshChat</span><i /><strong>{t(tab ? "设置" : shownRoom ? "房间" : "语音大厅")}</strong></div>
        <div className="topbar-actions"><PwaControls roomActive={Boolean(roomId || app.restoring || app.busy || working)} />
          <DebugControls enabled={app.settings.debugMode} /><LanguagePicker /><ThemeToggle /></div>
      </div>
      {!online && <p className="offline-note" role="status">{t("当前处于离线状态。加入房间和通话需要网络。")}</p>}
      {tab ? <Suspense fallback={<main className="main"><p role="status">{t("正在加载设置…")}</p></main>}>
        <Settings app={app} tab={tab} onTab={onSettings} />
      </Suspense> :
        shownRoom ? <Suspense fallback={<main className="main room-view"><p role="status">{t("正在加载房间…")}</p></main>}>
          <Room key={shownRoom.id} app={app} onSettings={onSettings} onLeave={leave} compact={compactRoom}
            chatCaptions={app.captionsEnabled && captionDock?.roomId === shownRoom.id && captionDock.visible}
            showChatCaptions={visible => setCaptionDock(current => visible || current?.roomId === shownRoom.id
              ? { roomId: shownRoom.id, visible } : current)}
            undockCaptions={() => setCaptionDock(null)} />
        </Suspense> :
        <Lobby settings={app.settings} recentRoom={roomId && roomName ? { id: roomId, name: roomName, count: app.members.length } : undefined}
          checkRoom={app.checkRoom} onCreate={() => open({ type: "create" })} onJoin={joinRoom} onSettings={onSettings} />}
      <Footer peers={roomId && app.settings.showNetworkRates ? app.media.peers : undefined} />
    </div>
    {admission && <Dialog key={admission.type} title={t(admission.type === "create" ? "创建房间" : "加入房间")} onClose={closeAdmission}>
      <Admission key={admission.type === "join" ? admission.id : "create"} app={app} roomId={admission.type === "join" ? admission.id : undefined} submit={submit} />
    </Dialog>}
    {confirmation && <Dialog title={t(confirmation.action ? "切换房间？" : "退出当前房间？")} onClose={() => { if (!operation.current) setConfirmation(null); }}>
      <div className="form-stack">
        <p>{t("当前房间：{name}", { name: confirmation.roomName })}</p>
        {confirmation.target && <p>{t("目标房间：{name}", { name: confirmation.target })}</p>}
        <p className="form-note">{t("继续将断开当前语音连接。")}</p>
        <div className="form-actions">
          <Button variant="secondary" disabled={working} onClick={() => setConfirmation(null)}>{t("取消")}</Button>
          <Button variant="danger" disabled={working || app.busy} onClick={() => void complete(confirmation)}>
            {t(confirmation.action ? "断开并继续" : "退出当前房间")}
          </Button>
        </div>
      </div>
    </Dialog>}
    <ToastHost />
    {!compactRoom && roomId && app.captionsEnabled && captionDock?.roomId !== roomId && <CaptionOverlay key={roomId} roomId={roomId}
      selfId={app.selfId} onSettings={() => onSettings("captions")} onDock={() => {
        setCaptionDock({ roomId, visible: true });
        if (!shownRoom) showRoom(roomId);
      }} />}
  </div>;
}

export default App;
