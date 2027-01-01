import { useI18n } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { AudioLines, Bell, Bug, Captions, MonitorUp, Network, ShieldCheck } from "lucide-react";
import type { MeshChat } from "../state/useMeshChat";
import { bitrateRange, screenBitrate, screenFrameRates, screenResolutions, type AsrLang, type AsrThreads, type AudioProcessingMode, type BitrateMode, type MeshSettings } from "../rtc/types";
import { asrLangNames, downloadModel, speechModel } from "../rtc/asrModels";
import { customTurnServer } from "../rtc/turn";
import { desktopPermission, requestDesktopPermission } from "../state/notifications";
import type { SettingsTab } from "../state/navigation";
import { pushToast } from "../state/toasts";
import { policyName } from "./connectionLabels";
import { Button } from "./ui/Button";
import { AudioProcessing } from './AudioProcessing';
import { MicrophoneTest } from './MicrophoneTest';
import { CaptionHistorySettings, CaptionMicrophoneTest, CaptionModelManager } from './CaptionSettings';

function Toggle({ label, checked, change, disabled }: { label: string; checked: boolean; change(v: boolean): void; disabled?: boolean }) {
  return <label className="toggle-line"><span>{label}</span><input type="checkbox" role="switch" disabled={disabled} checked={checked} onChange={e => change(e.target.checked)} /></label>;
}

function Volume({ label, value, mode, change, changeMode }: {
  label: string; value: number; mode: MeshSettings["inputGainMode"]; change(v: number): void; changeMode(mode: MeshSettings["inputGainMode"]): void;
}) {
  const { t } = useI18n();
  return <div className="form-stack">
    <label>{label}<select value={mode} onChange={e => changeMode(e.currentTarget.value === "auto" ? "auto" : "manual")}>
      <option value="manual">{t("手动 · 最高 300%")}</option>
      <option value="auto">{t("自动 · 最高 200%")}</option>
    </select></label>
    {mode === "manual" && <label className="range-row"><span>{label}<small>{Math.round(value * 100)}%</small></span>
      <input type="range" min="0" max="300" value={Math.round(value * 100)} onChange={e => change(e.currentTarget.valueAsNumber / 100)} /></label>}
  </div>;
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
  return <main className="main settings-page">
    <header className="page-heading"><h1>{t("设置")}</h1></header>
    <nav className="settings-tabs" aria-label={t("设置分类")}>{([["audio",t("音频"),AudioLines],["captions",t("字幕"),Captions],["screen",t("屏幕共享"),MonitorUp],["network",t("网络"),Network],["notifications",t("通知"),Bell],["privacy",t("隐私"),ShieldCheck],["debug",t("调试"),Bug]] as const).map(([id,label,Icon]) => <button type="button" key={id} aria-pressed={tab === id} onClick={() => { onTab(id); setFeedback(""); }}><Icon size={16} /><span>{label}</span></button>)}</nav>
    <form className="form-stack settings-panel" onSubmit={async e => { e.preventDefault(); if (!validateTurn()) { onTab("network"); return; } setWorking(true); try { await app.updateSettings(draft); pushToast({ type: "success", title: t("设置已保存。") }); } catch { /* RoomClient reports the error globally. */ } finally { if (mounted.current) setWorking(false); } }}>
      {tab === "audio" && <>
        <div className="field-pair"><label>{t("麦克风")}<select value={draft.inputDevice} onChange={e => edit("inputDevice", e.target.value)}><option value="">{t("系统默认")}</option>{deviceOptions("audioinput")}</select></label>
          <label>{t("输出设备")}<select disabled={!canSelectOutput} value={draft.outputDevice} onChange={e => edit("outputDevice", e.target.value)}><option value="">{canSelectOutput ? t("系统默认") : t("由系统控制")}</option>{deviceOptions("audiooutput")}</select></label></div>
        <MicrophoneTest app={app} options={draft} onDevices={refreshDevices} changeGate={(noiseGateMode, noiseGateThresholdDbfs) => {
          setDraft(current => ({ ...current, noiseGateMode, noiseGateThresholdDbfs }));
          void app.updateSettings({ ...app.settings, noiseGateMode, noiseGateThresholdDbfs }).catch(() => {});
        }} />
        <div className="field-pair">
          <Volume label={t("输入音量")} mode={draft.inputGainMode} value={draft.inputVolume} change={v => edit("inputVolume", v)} changeMode={mode => edit("inputGainMode", mode)} />
          <Volume label={t("输出音量")} mode={draft.outputGainMode} value={draft.outputVolume} change={v => edit("outputVolume", v)} changeMode={mode => edit("outputGainMode", mode)} />
        </div>
        <AudioProcessing mode={draft.audioProcessingMode} audio={app.mesh ? app.media.audio : undefined}
          busy={working} change={value => void changeAudioMode(value)} />
        <div className="toggle-group">{([
          ["echoCancellation", t("回声消除")], ["noiseSuppression", t("噪声抑制")], ["autoGainControl", t("浏览器原生自动增益")],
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
      {tab === "captions" && <>
        <p className="form-note">{t("字幕可在房间内开启，语音在本机识别。")}</p>
        <div className="field-pair">
          <label>{t("识别语言")}<select value={draft.asrLang} onChange={e => {
            const lang = e.currentTarget.value as AsrLang;
            edit("asrLang", lang);
            if (lang !== "auto") void downloadModel(speechModel(lang)).catch(() => {});
          }}>
            {(Object.keys(asrLangNames) as AsrLang[]).map(lang => <option key={lang} value={lang}>{lang === 'auto' ? t('自动检测') : asrLangNames[lang]}</option>)}
          </select></label>
          <label>{t("推理线程")}<select value={draft.asrThreads} onChange={e => edit("asrThreads", e.target.value as AsrThreads)}>
            <option value="single">{t("单线程")}</option>
            <option value="multi" disabled={!globalThis.crossOriginIsolated}>{t("多线程（更快，需跨源隔离）")}</option>
          </select></label>
        </div>
        {draft.asrLang === 'auto' && <p className="form-note">{t("自动检测每位说话人的中、英、日语，按需下载识别模型。")}</p>}
        <div className="caption-settings-grid">
          <CaptionModelManager />
          <CaptionMicrophoneTest key={JSON.stringify([draft.asrLang, draft.asrThreads, draft.inputDevice, draft.inputGainMode, draft.inputVolume, draft.audioProcessingMode])} options={draft} />
        </div>
        <CaptionHistorySettings />
      </>}
      {tab === "screen" && <>
        <div className="field-pair">
          <label>{t("共享上传模式")}<select value={draft.screenMode} onChange={e => edit("screenMode", e.currentTarget.value as MeshSettings["screenMode"])}>
            <option value="adaptive">{t("按上传带宽自动调整")}</option><option value="manual">{t("手动")}</option>
          </select></label>
          <label>{t("画面质量偏好")}<select value={draft.screenQuality} onChange={e => edit("screenQuality", e.currentTarget.value as MeshSettings["screenQuality"])}>
            <option value="detail">{t("文字与细节优先")}</option><option value="balanced">{t("均衡")}</option><option value="motion">{t("流畅度优先")}</option>
          </select></label>
        </div>
        <div className="field-pair">
          <label>{t("共享最高分辨率")}<select value={draft.screenResolution} onChange={e => edit("screenResolution", Number(e.target.value) as MeshSettings["screenResolution"])}>
            {screenResolutions.map(value => <option key={value} value={value}>{value}p</option>)}
          </select></label>
          <label>{t("共享最高帧率")}<select value={draft.screenFps} onChange={e => edit("screenFps", Number(e.target.value) as MeshSettings["screenFps"])}>
            {screenFrameRates.map(value => <option key={value} value={value}>{value} fps</option>)}
          </select></label>
        </div>
        <label className="range-row"><span>{t("每位观看者的共享视频码率上限")}<small>{draft.screenBitrateKbps} Kbps</small></span>
          <input type="range" min={screenBitrate.min} max={screenBitrate.max} step={100} value={draft.screenBitrateKbps}
            onChange={e => edit("screenBitrateKbps", e.currentTarget.valueAsNumber)} /></label>
        <Toggle label={t("共享桌面音频")} checked={draft.screenAudio} change={value => edit("screenAudio", value)} />
        <p className="form-note">{t("桌面音频取决于浏览器和捕捉来源。开启后，请在下次启动共享时选择支持音频的来源。")}</p>
        <p className="form-note">{t("每位观看者都会占用一份上行带宽。建议房间人数控制在 5 人以内。")}</p>
      </>}
      {tab === "network" && <>
        <Toggle label={t("在底部显示实时上下行")} checked={draft.showNetworkRates} change={value => edit("showNetworkRates", value)} />
        <label>{t("网速采样间隔")}<input type="number" min="0.5" max="30" step="0.5" required
          value={draft.networkIntervalMs / 1000} disabled={!draft.showNetworkRates}
          onChange={e => { if (e.currentTarget.validity.valid) edit("networkIntervalMs", Math.round(e.currentTarget.valueAsNumber * 1000)); }} /></label>
        <label>{t("直连失败时")}<select value={draft.relayPolicy} onChange={e => edit("relayPolicy",e.target.value as MeshSettings["relayPolicy"])}>{Object.entries(policyName).map(([id,name]) => <option key={id} value={id}>{t(name)}</option>)}</select></label>
        <p className="form-note"><strong>{t("自定义 TURN")}</strong><br />{t("未填写自定义 TURN 地址时，只会尝试直连。")}</p>
        <label>{t("TURN 地址")}<input autoComplete="off" placeholder="turn:turn.example.com:3478, turns:turn.example.com:5349" value={draft.turnUrl} onChange={e => edit("turnUrl",e.target.value)} /></label>
        <div className="field-pair"><label>{t("TURN 用户名")}<input autoComplete="off" value={draft.turnUsername} onChange={e => edit("turnUsername",e.target.value)} /></label><label>{t("TURN 密码")}<input type="password" autoComplete="off" value={draft.turnPassword} onChange={e => edit("turnPassword",e.target.value)} /></label></div>
        {app.mesh ? <Button type="button" variant="secondary" disabled={working || !draft.turnUrl.trim()} onClick={async () => {
          if (!validateTurn()) return;
          setWorking(true); setFeedback("正在测试 TURN 候选地址…");
          try { await app.updateSettings(draft); const ok = await app.mesh?.testTurn(); setFeedback(ok ? "已成功获取 TURN 中继候选地址。" : "未获得中继候选地址，请检查凭证或网络。"); }
          catch (cause) { setFeedback(cause instanceof Error ? cause.message : "TURN 服务测试失败。"); } finally { setWorking(false); }
        }}>{t("应用并测试 TURN")}</Button> : <p className="form-note">{t("加入房间后可测试 TURN 服务，并查看每位成员的 IPv4、IPv6 或中继连接状态。")}</p>}
      </>}
      {tab === "notifications" && <NotificationSettings settings={draft} onEdit={edit} />}
      {tab === "privacy" && <><Toggle label={t("向新成员共享最近聊天记录")} checked={draft.shareHistory} change={v => edit("shareHistory",v)} />
        <label>{t("历史消息条数上限")}<input type="number" min="0" max="100" required disabled={!draft.shareHistory}
          value={draft.historyMessageLimit} onChange={e => { if (e.currentTarget.validity.valid) edit("historyMessageLimit", e.currentTarget.valueAsNumber); }} /></label>
        <label>{t("历史附件预算")}<select disabled={!draft.shareHistory} value={draft.historyBudgetMB < 0 ? "auto" : "manual"}
          onChange={e => edit("historyBudgetMB", e.currentTarget.value === "auto" ? -1 : 32)}>
          <option value="auto">{t("按 Mesh 带宽自动调整")}</option><option value="manual">{t("手动")}</option>
        </select></label>
        {draft.historyBudgetMB >= 0 && <label>{t("历史附件上限（MB）")}<input type="number" min="0" max="1024" required disabled={!draft.shareHistory}
          value={draft.historyBudgetMB} onChange={e => { if (e.currentTarget.validity.valid) edit("historyBudgetMB", e.currentTarget.valueAsNumber); }} /></label>}
        <p className="form-note">{t("新成员可同步最近 100 条消息。附件大小受预算限制，估算不可用时使用 2 MB。")}</p></>}
      {tab === "debug" && <><Toggle label={t("启用调试日志")} checked={draft.debugMode} change={debugMode => {
        edit("debugMode", debugMode);
        void app.updateSettings({ ...app.settings, debugMode }).catch(() => {});
      }} /><p className="form-note">{t("调试日志仅存于当前页面内存，最多保留 2000 条。")}</p></>}
      {feedback && <p className="inline-feedback" role="status">{message(feedback)}</p>}
      <div className="form-actions"><Button disabled={working}>{t("保存设置")}</Button></div>
    </form>
  </main>;
}
