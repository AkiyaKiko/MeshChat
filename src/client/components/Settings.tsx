import { Input } from './komponents/input'
import { useI18n } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { AudioLines, Bell, Bug, Network, ShieldCheck } from "lucide-react";
import type { MeshChat } from "../state/useMeshChat";
import { bitrateRange, type AudioProcessingMode, type BitrateMode, type MeshSettings } from "../rtc/types";
import { customTurnServer } from "../rtc/turn";
import { desktopPermission, requestDesktopPermission } from "../state/notifications";
import type { SettingsTab } from "../state/navigation";
import { pushToast } from "../state/toasts";
import { policyName } from "./connectionLabels";
import { Button } from "./ui/Button";
import { AudioProcessing } from './AudioProcessing';
import { MicrophoneTest } from './MicrophoneTest';
import { Switch } from "./komponents/switch";
import { motionProps } from "../lib/komponents-motion";

function Toggle({ label, checked, change, disabled }: { label: string; checked: boolean; change(v: boolean): void; disabled?: boolean }) {
  return <label className="toggle-line"><span>{label}</span><Switch motion="fade" motionDuration={150}
    disabled={disabled} checked={checked} onCheckedChange={change} /></label>;
}

function Volume({ label, value, change }: { label: string; value: number; change(v: number): void }) {
  return <label className="range-row"><span>{label}<small>{Math.round(value * 100)}%</small></span>
    <input type="range" min="0" max="100" value={Math.round(value * 100)} onChange={e => change(Number(e.target.value) / 100)} /></label>;
}

const permissionLabel = {
  default: "尚未授权系统通知。", granted: "已允许系统通知。",
  denied: "系统通知权限已被拒绝。可在浏览器的站点设置中修改。",
  unsupported: "此浏览器不支持系统通知。",
} as const;

function NotificationSettings({ settings, onEdit }: { settings: MeshSettings; onEdit: <K extends keyof MeshSettings>(key: K, value: MeshSettings[K]) => void }) {
  const { t } = useI18n();
  const [permission, setPermission] = useState(desktopPermission);
  const [requesting, setRequesting] = useState(false);
  useEffect(() => {
    const update = () => setPermission(desktopPermission());
    let status: PermissionStatus | undefined;
    let listening = true;
    void navigator.permissions?.query({ name: "notifications" }).then(result => {
      if (!listening) return;
      status = result;
      status.addEventListener("change", update);
      update();
    }).catch(() => {});
    window.addEventListener("focus", update);
    return () => {
      listening = false;
      status?.removeEventListener("change", update);
      window.removeEventListener("focus", update);
    };
  }, []);
  return <>
    <div className="toggle-group">{([
      ["messageSoundEnabled", "消息声音"],
      ["inAppNotificationsEnabled", "页面内通知"],
      ["desktopNotificationsEnabled", "系统通知"],
      ["silentDesktopNotifications", "静默系统通知"],
    ] as const).map(([key, label]) => <Toggle key={key} label={t(label)} checked={settings[key]} change={value => onEdit(key, value)} />)}</div>
    <div className="notification-permission">
      <div><p className="form-note" role="status">{t(permissionLabel[permission])}</p>
        <p className="form-note">{t("系统通知仅在 MeshChat 页面打开时可用。")}</p></div>
      <Button type="button" variant="secondary" size="small" disabled={requesting || permission !== "default"} onClick={async () => {
        setRequesting(true);
        try {
          const next = await requestDesktopPermission();
          setPermission(next);
          if (next === "granted") onEdit("desktopNotificationsEnabled", true);
        } finally { setRequesting(false); }
      }}>{t("启用系统通知")}</Button>
    </div>
  </>;
}

export function Settings({ app, tab, onTab }: { app: MeshChat; tab: SettingsTab; onTab(tab: SettingsTab): void }) {
  const { t, message } = useI18n();
  const [draft, setDraft] = useState(app.settings);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [feedback, setFeedback] = useState("");
  const [working, setWorking] = useState(false);
  const mounted = useRef(true);
  const [refreshDevices] = useState(() => () => {
    void navigator.mediaDevices?.enumerateDevices().then(list => { if (mounted.current) setDevices(list); }).catch(() => {});
  });
  useEffect(() => {
    mounted.current = true;
    refreshDevices();
    navigator.mediaDevices?.addEventListener("devicechange", refreshDevices);
    return () => { mounted.current = false; navigator.mediaDevices?.removeEventListener("devicechange", refreshDevices); };
  }, [refreshDevices]);
  const edit = <K extends keyof MeshSettings>(key: K, value: MeshSettings[K]) => setDraft(s => ({ ...s, [key]: value }));
  function changeBitrate(bitrateMode: BitrateMode, maxBitrateKbps: number) {
    setDraft(current => ({ ...current, bitrateMode, maxBitrateKbps }));
    void app.updateSettings({ ...app.settings, bitrateMode, maxBitrateKbps }).catch(() => {});
  }
  async function changeAudioMode(audioProcessingMode: AudioProcessingMode) {
    edit("audioProcessingMode", audioProcessingMode);
    app.clearError();
    setWorking(true);
    try { await app.updateSettings({ ...app.settings, audioProcessingMode }); }
    catch { /* The surrounding settings dialog shows the capture error. */ }
    finally { if (mounted.current) setWorking(false); }
  }
  function validateTurn() {
    try { customTurnServer(draft); return true; }
    catch (cause) { setFeedback(cause instanceof Error ? cause.message : "TURN 服务测试失败。"); return false; }
  }
  const canSelectOutput = typeof HTMLMediaElement !== "undefined" && ("setSinkId" in HTMLMediaElement.prototype || (typeof AudioContext !== "undefined" && "setSinkId" in AudioContext.prototype));
  const deviceOptions = (kind: MediaDeviceKind) => devices.filter(d => d.kind === kind && d.deviceId && d.deviceId !== "default").map((d, i) => <option value={d.deviceId} key={d.deviceId}>{d.label || t("设备 {count}", { count: i + 1 })}</option>);
  return <main className="main settings-page" {...motionProps({ motion: "fade", motionDuration: 160 })}>
    <header className="page-heading"><h1>{t("设置")}</h1></header>
    <nav className="settings-tabs" aria-label={t("设置分类")}>{([["audio",t("音频"),AudioLines],["network",t("网络"),Network],["notifications",t("通知"),Bell],["privacy",t("隐私"),ShieldCheck],["debug",t("调试"),Bug]] as const).map(([id,label,Icon]) => <button type="button" key={id} aria-pressed={tab === id} onClick={() => { onTab(id); setFeedback(""); }}><Icon size={16} /><span>{label}</span></button>)}</nav>
    <form className="form-stack settings-panel" onSubmit={async e => { e.preventDefault(); if (!validateTurn()) { onTab("network"); return; } setWorking(true); try { await app.updateSettings(draft); pushToast({ type: "success", title: t("设置已保存。") }); } catch { /* RoomClient reports the error globally. */ } finally { if (mounted.current) setWorking(false); } }}>
      {tab === "audio" && <>
        <div className="field-pair"><label>{t("麦克风")}<select value={draft.inputDevice} onChange={e => edit("inputDevice", e.target.value)}><option value="">{t("系统默认")}</option>{deviceOptions("audioinput")}</select></label>
          <label>{t("输出设备")}<select disabled={!canSelectOutput} value={draft.outputDevice} onChange={e => edit("outputDevice", e.target.value)}><option value="">{canSelectOutput ? t("系统默认") : t("由系统控制")}</option>{deviceOptions("audiooutput")}</select></label></div>
        <MicrophoneTest app={app} options={draft} onDevices={refreshDevices} changeGate={(noiseGateMode, noiseGateThresholdDbfs) => {
          setDraft(current => ({ ...current, noiseGateMode, noiseGateThresholdDbfs }));
          void app.updateSettings({ ...app.settings, noiseGateMode, noiseGateThresholdDbfs }).catch(() => {});
        }} />
        <div className="field-pair"><Volume label={t("输入音量")} value={draft.inputVolume} change={v => edit("inputVolume", v)} /><Volume label={t("输出音量")} value={draft.outputVolume} change={v => edit("outputVolume", v)} /></div>
        <AudioProcessing mode={draft.audioProcessingMode} audio={app.mesh ? app.media.audio : undefined}
          busy={working} change={value => void changeAudioMode(value)} />
        <div className="toggle-group">{([
          ["echoCancellation", t("回声消除")], ["noiseSuppression", t("噪声抑制")], ["autoGainControl", t("自动增益")],
          ["pushToTalk", t("按住说话（空格键）")], ["membershipSounds", t("成员进出提示音")],
        ] as const).map(([key, label]) => {
          const enhancedNS = key === "noiseSuppression" && draft.audioProcessingMode === "enhanced";
          return <Toggle key={key} label={enhancedNS ? t("原生降噪（由 RNNoise 代替）") : label}
            checked={!enhancedNS && draft[key]} disabled={enhancedNS} change={value => edit(key, value)} />;
        })}</div>
        <label>{t("语音码率")}<select value={draft.bitrateMode} onChange={e => changeBitrate(e.target.value as BitrateMode, draft.maxBitrateKbps)}>
          <option value="adaptive">{t("自适应")}</option><option value="manual">{t("手动")}</option>
        </select></label>
        <label className="range-row"><span>{t("最大音频码率上限")}<small>{t("当前上限：{count} Kbps", { count: draft.maxBitrateKbps })}</small></span>
          <input type="range" min={bitrateRange.min} max={bitrateRange.max} step={1} value={draft.maxBitrateKbps} aria-label={t("最大音频码率上限")}
            onChange={e => changeBitrate(draft.bitrateMode, e.currentTarget.valueAsNumber)} />
        </label>
        <p className="form-note">{t("上限按成员限制 Opus 音频发送。实际码率取决于网络和浏览器编码器，可能更低。")} {t("自适应会按网络状况降低码率。提高上限可能增加多人房间的总上行带宽。")}</p>
      </>}
      {tab === "network" && <>
        <label>{t("直连失败时")}<select value={draft.relayPolicy} onChange={e => edit("relayPolicy",e.target.value as MeshSettings["relayPolicy"])}>{Object.entries(policyName).map(([id,name]) => <option key={id} value={id}>{t(name)}</option>)}</select></label>
        <p className="form-note"><strong>{t("自定义 TURN")}</strong><br />{t("未填写自定义 TURN 地址时，只会尝试直连。")}</p>
        <label>{t("TURN 地址")}<Input autoComplete="off" placeholder="turn:turn.example.com:3478, turns:turn.example.com:5349" value={draft.turnUrl} onChange={e => edit("turnUrl",e.target.value)} /></label>
        <div className="field-pair"><label>{t("TURN 用户名")}<Input autoComplete="off" value={draft.turnUsername} onChange={e => edit("turnUsername",e.target.value)} /></label><label>{t("TURN 密码")}<Input type="password" autoComplete="off" value={draft.turnPassword} onChange={e => edit("turnPassword",e.target.value)} /></label></div>
        {app.mesh ? <Button type="button" variant="secondary" disabled={working || !draft.turnUrl.trim()} onClick={async () => {
          if (!validateTurn()) return;
          setWorking(true); setFeedback("正在测试 TURN 候选地址…");
          try { await app.updateSettings(draft); const ok = await app.mesh?.testTurn(); setFeedback(ok ? "已成功获取 TURN 中继候选地址。" : "未获得中继候选地址，请检查凭证或网络。"); }
          catch (cause) { setFeedback(cause instanceof Error ? cause.message : "TURN 服务测试失败。"); } finally { setWorking(false); }
        }}>{t("应用并测试 TURN")}</Button> : <p className="form-note">{t("加入房间后可测试 TURN 服务，并查看每位成员的 IPv4、IPv6 或中继连接状态。")}</p>}
      </>}
      {tab === "notifications" && <NotificationSettings settings={draft} onEdit={edit} />}
      {tab === "privacy" && <><Toggle label={t("向新成员共享最近聊天记录")} checked={draft.shareHistory} change={v => edit("shareHistory",v)} /><p className="form-note">{t("新成员会向在线成员请求最近 100 条消息。消息只保存在当前页面内存中，离开后清除。")}</p></>}
      {tab === "debug" && <><Toggle label={t("启用调试日志")} checked={draft.debugMode} change={debugMode => {
        edit("debugMode", debugMode);
        void app.updateSettings({ ...app.settings, debugMode }).catch(() => {});
      }} /><p className="form-note">{t("调试日志仅存于当前页面内存，最多保留 2000 条。")}</p></>}
      {feedback && <p className="inline-feedback" role="status">{message(feedback)}</p>}
      <div className="form-actions"><Button disabled={working}>{t("保存设置")}</Button></div>
    </form>
  </main>;
}
