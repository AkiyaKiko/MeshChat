import { useI18n } from "../i18n";
import { audioEffects, type AudioDiagnostics, type AudioProcessingMode } from "../rtc/types";

const statusLabel = {
  standard: "标准音频处理", loading: "正在加载 RNNoise…", active: "增强降噪已运行",
  unavailable: "增强降噪不可用", fallback: "正在使用或恢复标准模式",
} as const;
const issues = {
  "worklet-unsupported": "浏览器不支持 AudioWorklet。",
  "sample-rate": "浏览器无法提供 48 kHz AudioContext。",
  wasm: "浏览器未能启用 WebAssembly SIMD。",
  model: "无法从本站加载 RNNoise 模型。",
  worklet: "无法加载 RNNoise AudioWorklet。",
  initialization: "RNNoise 初始化失败或超时。",
  "native-ns": "无法确认浏览器原生降噪已关闭。",
  capture: "无法使用增强模式采集麦克风。",
  runtime: "RNNoise 音频处理器停止运行。",
  buffer: "RNNoise 音频缓冲出现异常。",
  output: "RNNoise 产生了无效的音频输出。",
} as const;
const labels = { echoCancellation: "回声消除", noiseSuppression: "噪声抑制", autoGainControl: "自动增益" } as const;
function mobileAudioDevice() {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export function AudioProcessing({ mode, audio, busy, change }: {
  mode: AudioProcessingMode; audio?: AudioDiagnostics; busy: boolean; change(mode: AudioProcessingMode): void;
}) {
  const { t } = useI18n();
  const onOff = (value?: boolean) => value === undefined ? t("未知") : t(value ? "开启" : "关闭");
  return <div className="form-stack">
    <label>{t("音频处理模式")}
      <select value={mode} disabled={busy} onChange={e => change(e.target.value as AudioProcessingMode)}>
        <option value="standard">{t("标准")}</option>
        <option value="enhanced">{t("增强降噪")}</option>
      </select>
    </label>
    <p className="form-note">{mode === "enhanced"
      ? t("RNNoise 在浏览器本地处理麦克风。首次使用约需加载 3.5 MB 模型，并增加约 30 ms 处理延迟及少量 CPU 开销。")
      : t("使用浏览器原生回声消除、降噪和自动增益。")}</p>
    {mode === "enhanced" && <p className="form-note">{t("增强模式由 RNNoise 降噪。若停顿时背景噪声变大，可尝试关闭自动增益。")}</p>}
    {mode === "enhanced" && mobileAudioDevice() && <p className="form-note audio-battery">{t("增强降噪会持续使用设备 CPU。长时间使用可能增加耗电量和设备温度；可随时切回标准模式。")}</p>}
    {audio ? <details className="audio-diagnostics" open>
      <summary>{t("音频诊断")}</summary>
      <p className="form-note" role="status">{t(statusLabel[audio.status])}{audio.status === "unavailable" && <> · {t("正在使用或恢复标准模式")}</>}</p>
      {audio.issue && <p className="form-note">{t(issues[audio.issue])}</p>}
      <dl className="stat-list">
        <div><dt>{t("实际处理模式")}</dt><dd>{t(audio.mode === "enhanced" ? "增强降噪" : "标准")}</dd></div>
        <div><dt>RNNoise</dt><dd>{t(audio.rnnoise ? "已初始化" : "未初始化")}</dd></div>
        <div><dt>{t("AudioContext 采样率")}</dt><dd>{audio.sampleRate ? audio.sampleRate + " Hz" : "—"}</dd></div>
        <div><dt>{t("麦克风采样率")}</dt><dd>{audio.track?.sampleRate ? audio.track.sampleRate + " Hz" : "—"}</dd></div>
        <div><dt>{t("麦克风声道数")}</dt><dd>{audio.track?.channelCount ?? "—"}</dd></div>
        <div><dt>{t("麦克风采样位数")}</dt><dd>{audio.track?.sampleSize ?? "—"}</dd></div>
        <div><dt>{t("麦克风采集延迟")}</dt><dd>{audio.track?.latency === undefined ? "—" : (audio.track.latency * 1000).toFixed(1) + " ms"}</dd></div>
        <div><dt>{t("输入 RMS")}</dt><dd>{audio.rms.toFixed(4)}</dd></div>
        <div><dt>{t("输入峰值")}</dt><dd>{audio.peak.toFixed(4)}</dd></div>
        <div><dt>{t("输入削波")}</dt><dd>{t(audio.clipping ? "检测到削波" : "未检测到削波")}</dd></div>
        {audioEffects.map(key => {
          const effect = audio.effects?.[key];
          return <div key={key}><dt>{t(labels[key])}</dt><dd>{onOff(effect?.applied)}
            {effect && <small>{t("请求 {requested} · {support}", {
              requested: onOff(effect.requested), support: t(effect.supported ? "受支持" : "不受支持"),
            })}</small>}</dd></div>;
        })}
      </dl>
    </details> : <p className="form-note">{t("加入房间后应用所选模式并显示实际采集状态。")}</p>}
  </div>;
}
