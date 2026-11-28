import { useI18n } from "../i18n";
import { useEffect, useId, useRef, useState } from "react";
import { AudioLines, Bell, Mic, Network, ShieldCheck } from "lucide-react";
import type { MeshChat } from "../state/useMeshChat";
import { voiceThreshold, type MeshSettings } from "../rtc/types";
import { signalRms } from "../rtc/voiceActivity";
import { customTurnServer } from "../rtc/turn";
import { desktopPermission, requestDesktopPermission } from "../state/notifications";
import type { SettingsTab } from "./Lobby";
import { policyName } from "./connectionLabels";
import { Button } from "./ui/Button";

function Toggle({ label, checked, change }: { label: string; checked: boolean; change(v: boolean): void }) {
  return <label className="toggle-line"><span>{label}</span><input type="checkbox" role="switch" checked={checked} onChange={e => change(e.target.checked)} /></label>;
}

function Volume({ label, value, change }: { label: string; value: number; change(v: number): void }) {
  return <label className="range-row"><span>{label}<small>{Math.round(value * 100)}%</small></span>
    <input type="range" min="0" max="100" value={Math.round(value * 100)} onChange={e => change(Number(e.target.value) / 100)} /></label>;
}

function SpeakingThreshold({ value, change }: { value: number; change(value: number): void }) {
  const { t } = useI18n();
  const helpId = useId();
  const label = t("语音触发阈值");
  return <div className="form-stack">
    <label className="range-row"><span>{label}<small>{value} dBFS</small></span>
      <input type="range" aria-label={label} aria-describedby={helpId} aria-valuetext={value + " dBFS"}
        min={voiceThreshold.min} max={voiceThreshold.max} step={voiceThreshold.step}
        value={value} onChange={e => change(e.target.valueAsNumber)} />
    </label>
    <p className="form-note" id={helpId}>{t("降低阈值更容易检测到轻声。提高阈值可减少背景噪声触发。此设置仅影响成员高亮和排序。")}</p>
    <div><Button type="button" variant="secondary" size="small" disabled={value === voiceThreshold.defaultValue}
      onClick={() => change(voiceThreshold.defaultValue)}>{t("恢复默认阈值")}</Button></div>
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

function InputTest({ app, options, onDevices }: { app: MeshChat; options: MeshSettings; onDevices(): void }) {
  const { t, message } = useI18n();
  const [testing, setTesting] = useState(false);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!testing || app.mesh) return;
    let active = true, frame = 0;
    let stream: MediaStream | undefined, context: AudioContext | undefined;
    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("请使用 HTTPS 或 localhost 打开页面并允许麦克风访问。");
      const source = await navigator.mediaDevices.getUserMedia({ audio: {
        deviceId: options.inputDevice ? { exact: options.inputDevice } : undefined,
        echoCancellation: options.echoCancellation, noiseSuppression: options.noiseSuppression,
        autoGainControl: options.autoGainControl,
      } });
      if (!active) { source.getTracks().forEach(t => t.stop()); return; }
      stream = source; context = new AudioContext();
      const analyser = context.createAnalyser();
      context.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      await context.resume();
      if (!active) return;
      onDevices();
      function draw() {
        analyser.getFloatTimeDomainData(samples);
        const rms = signalRms(samples);
        setLevel(Math.min(1, rms * 4 * options.inputVolume));
        frame = requestAnimationFrame(draw);
      }
      draw();
    }
    void start().catch(() => { if (active) { setError("无法读取麦克风，请检查浏览器权限及输入设备。"); setTesting(false); } });
    return () => {
      active = false; cancelAnimationFrame(frame);
      stream?.getTracks().forEach(t => t.stop());
      if (context) void context.close().catch(() => {});
    };
  }, [testing, app.mesh, options.inputDevice, options.echoCancellation, options.noiseSuppression, options.autoGainControl, options.inputVolume, onDevices]);
  return <div><div className="mic-test"><Button type="button" size="small" variant="secondary" onClick={async () => {
    setError("");
    if (!testing && app.mesh && !app.media.micReady) {
      try { await app.mesh.startMicrophone(); } catch { setError("麦克风不可用，请检查输入设备。"); return; }
    }
    setTesting(!testing);
  }}><Mic size={15} />{testing ? t("结束测试") : t("测试麦克风")}</Button><meter aria-label={t("输入音量指示器")} min={0} max={1} value={testing ? app.mesh ? app.media.inputLevel : level : 0} /></div>{error && <p role="alert" className="form-note">{message(error)}</p>}</div>;
}

export function Settings({ app, initialTab, onDone }: { app: MeshChat; initialTab: SettingsTab; onDone(): void }) {
  const { t, message } = useI18n();
  const [tab, setTab] = useState(initialTab);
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
  function validateTurn() {
    try { customTurnServer(draft); return true; }
    catch (cause) { setFeedback(cause instanceof Error ? cause.message : "TURN 服务测试失败。"); return false; }
  }
  const canSelectOutput = typeof HTMLMediaElement !== "undefined" && ("setSinkId" in HTMLMediaElement.prototype || (typeof AudioContext !== "undefined" && "setSinkId" in AudioContext.prototype));
  const deviceOptions = (kind: MediaDeviceKind) => devices.filter(d => d.kind === kind && d.deviceId && d.deviceId !== "default").map((d, i) => <option value={d.deviceId} key={d.deviceId}>{d.label || t("设备 {count}", { count: i + 1 })}</option>);
  return <>
    <div className="settings-tabs">{([["audio",t("音频"),AudioLines],["network",t("网络"),Network],["notifications",t("通知"),Bell],["privacy",t("隐私"),ShieldCheck]] as const).map(([id,label,Icon]) => <button type="button" key={id} aria-pressed={tab === id} onClick={() => { setTab(id); setFeedback(""); }}><Icon size={16} />{label}</button>)}</div>
    <form className="form-stack" onSubmit={async e => { e.preventDefault(); if (!validateTurn()) { setTab("network"); return; } setWorking(true); try { await app.updateSettings(draft); onDone(); } catch { setFeedback("设置未能全部应用，请检查所选设备或 TURN 配置。"); } finally { if (mounted.current) setWorking(false); } }}>
      {tab === "audio" && <>
        <div className="field-pair"><label>{t("麦克风")}<select value={draft.inputDevice} onChange={e => edit("inputDevice", e.target.value)}><option value="">{t("系统默认")}</option>{deviceOptions("audioinput")}</select></label>
          <label>{t("输出设备")}<select disabled={!canSelectOutput} value={draft.outputDevice} onChange={e => edit("outputDevice", e.target.value)}><option value="">{canSelectOutput ? t("系统默认") : t("由系统控制")}</option>{deviceOptions("audiooutput")}</select></label></div>
        <InputTest app={app} options={draft} onDevices={refreshDevices} />
        <div className="field-pair"><Volume label={t("输入音量")} value={draft.inputVolume} change={v => edit("inputVolume", v)} /><Volume label={t("输出音量")} value={draft.outputVolume} change={v => edit("outputVolume", v)} /></div>
        <SpeakingThreshold value={draft.speakingThresholdDbfs} change={value => {
          edit("speakingThresholdDbfs", value);
          app.setSpeakingThreshold(value);
        }} />
        <div className="toggle-group">{([
          ["echoCancellation", t("回声消除")], ["noiseSuppression", t("噪声抑制")], ["autoGainControl", t("自动增益")],
          ["pushToTalk", t("按住说话（空格键）")], ["membershipSounds", t("成员进出提示音")],
        ] as const).map(([key, label]) => <Toggle key={key} label={label} checked={draft[key]} change={value => edit(key, value)} />)}</div>
        <label>{t("语音码率")}<select value={draft.bitrate} onChange={e => edit("bitrate", e.target.value as MeshSettings["bitrate"])}>{Object.entries({adaptive:t("自适应"),economy:t("经济 · 16 Kbps"),standard:t("标准 · 24 Kbps"),clear:t("清晰 · 32 Kbps"),high:t("高质量 · 48 Kbps"),custom:t("自定义")}).map(([k,v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        {draft.bitrate === "custom" && <label>{t("目标码率（16–64 Kbps）")}<input type="number" min={16} max={64} required value={draft.customKbps || ""} onChange={e => edit("customKbps", e.target.valueAsNumber || 0)} /></label>}
      </>}
      {tab === "network" && <>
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
      {tab === "privacy" && <><Toggle label={t("向新成员共享最近聊天记录")} checked={draft.shareHistory} change={v => edit("shareHistory",v)} /><p className="form-note">{t("新成员会向在线成员请求最近 100 条消息。消息只保存在当前页面内存中，离开后清除。")}</p></>}
      {feedback && <p className="inline-feedback" role="status">{message(feedback)}</p>}
      <div className="form-actions"><Button variant="secondary" type="button" onClick={onDone}>{t("关闭设置")}</Button><Button disabled={working}>{t("保存设置")}</Button></div>
    </form>
  </>;
}
