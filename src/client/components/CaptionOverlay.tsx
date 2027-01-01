import { useEffect, useId, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent } from "react";
import { Captions, ChevronLeft, ChevronRight, Grip, MessageSquare, Minus, PanelRight, PictureInPicture2, Settings2 } from "lucide-react";
import { useI18n } from "../i18n";
import { subscribeCaptions, captionState } from "../state/captions";
import { CaptionTimeline } from "./CaptionTimeline";

const positionKey = "meshchat.captions.position";
const minWidth = 260;
const maxWidth = 640;
const minHeight = 150;
const maxHeight = 480;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function readPosition() {
  const fallback = { x: Math.max(8, window.innerWidth - 400), y: Math.max(8, window.innerHeight - 280), width: 360, height: 230 };
  try {
    const raw = JSON.parse(localStorage.getItem(positionKey) ?? "null");
    if (raw && Number.isFinite(raw.x) && Number.isFinite(raw.y)) {
      return {
        x: Number(raw.x), y: Number(raw.y),
        width: Number.isFinite(raw.width) ? clamp(raw.width, minWidth, maxWidth) : fallback.width,
        height: Number.isFinite(raw.height) ? clamp(raw.height, minHeight, maxHeight) : fallback.height,
      };
    }
  } catch { /* Storage may be unavailable. */ }
  return fallback;
}

export function CaptionOverlay({ roomId, selfId, onSettings, onDock }: {
  roomId: string; selfId?: string | null; onSettings(): void; onDock(): void;
}) {
  const { t } = useI18n();
  const state = useSyncExternalStore(subscribeCaptions, captionState);
  const panelId = useId();
  const [box, setBox] = useState(readPosition);
  const [drawer, setDrawer] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [shift, setShift] = useState<number | null>(null);
  const gesture = useRef<{ kind: "move" | "resize" | "slide"; x: number; y: number; rect: DOMRect } | null>(null);
  const ignoreClick = useRef(false);
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    try { localStorage.setItem(positionKey, JSON.stringify(box)); } catch { /* Storage may be unavailable. */ }
  }, [box]);

  function begin(event: PointerEvent<HTMLElement>, kind: "move" | "resize" | "slide") {
    if (event.button !== 0 || !event.isPrimary) return;
    const rect = panelRef.current?.getBoundingClientRect();
    if (!rect) return;
    ignoreClick.current = false;
    gesture.current = { kind, x: event.clientX, y: event.clientY, rect };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function resize(rect: DOMRect, dx: number, dy: number) {
    const width = clamp(rect.width + dx, Math.min(minWidth, window.innerWidth - 16), Math.min(maxWidth, window.innerWidth - 16));
    const height = clamp(rect.height + dy, Math.min(minHeight, window.innerHeight - 16), Math.min(maxHeight, window.innerHeight - 16));
    setBox({
      width, height,
      x: clamp(rect.left, 8, window.innerWidth - width - 8),
      y: clamp(rect.top, 8, window.innerHeight - height - 8),
    });
  }

  function move(event: PointerEvent<HTMLElement>) {
    const drag = gesture.current;
    if (!drag) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (drag.kind === "resize") resize(drag.rect, dx, dy);
    else if (drag.kind === "move") setBox(current => ({
      ...current,
      x: clamp(drag.rect.left + dx, 8, window.innerWidth - drag.rect.width - 8),
      y: clamp(drag.rect.top + dy, 8, window.innerHeight - drag.rect.height - 8),
    }));
    else if (Math.abs(dx) >= 8 || shift !== null) {
      ignoreClick.current = true;
      setShift(hidden ? clamp(drag.rect.width + dx, 0, drag.rect.width) : clamp(dx, 0, drag.rect.width));
    }
  }

  function end(event: PointerEvent<HTMLElement>) {
    if (event.type === "pointerup" && gesture.current?.kind === "slide") {
      const dx = event.clientX - gesture.current.x;
      if (Math.abs(dx) >= 36) {
        ignoreClick.current = true;
        setHidden(dx > 0);
      }
    }
    gesture.current = null;
    setShift(null);
  }

  const pointerEvents = { onPointerMove: move, onPointerUp: end, onLostPointerCapture: end };
  const floatingStyle = {
    "--caption-x": box.x + "px", "--caption-y": box.y + "px",
    "--caption-width": box.width + "px", "--caption-height": box.height + "px",
  } as CSSProperties;
  const busy = state.status === "starting" || state.status === "downloading";
  const modeLabel = t(drawer ? "切换为悬浮字幕" : "切换为侧边字幕");
  const showLabel = t("显示实时字幕");
  const hideLabel = t("收起字幕抽屉");

  return <div className="caption-layer">
    {!drawer && hidden && <button type="button" className="caption-dock" style={floatingStyle}
      aria-label={showLabel} aria-controls={panelId} aria-expanded={false} onClick={() => setHidden(false)}><Captions size={18} /></button>}
    <div className={drawer ? "caption-drawer" : "caption-floating"} data-hidden={hidden}
      data-dragging={shift !== null} style={drawer ? (shift === null ? undefined : { transform: `translateX(${shift}px)` }) : floatingStyle}>
      {drawer && <button className="caption-drawer-handle" type="button" aria-controls={panelId} aria-expanded={!hidden}
        aria-label={hidden ? showLabel : hideLabel} title={hidden ? showLabel : hideLabel}
        onPointerDown={event => begin(event, "slide")} {...pointerEvents}
        onClick={event => { if (!event.detail || !ignoreClick.current) setHidden(!hidden); ignoreClick.current = false; }}>
        <Captions size={17} />{hidden ? <ChevronLeft size={15} /> : <ChevronRight size={15} />}
      </button>}
      <section id={panelId} ref={panelRef} className="caption-overlay" aria-label={t("实时字幕")} inert={hidden} aria-hidden={hidden}>
        <header className="caption-head" onPointerDown={event => {
          if (event.target instanceof Element && !event.target.closest("button")) begin(event, drawer ? "slide" : "move");
        }} {...pointerEvents}>
          <button type="button" aria-label={modeLabel} title={modeLabel} onClick={() => { setDrawer(!drawer); setHidden(false); }}>
            {drawer ? <PictureInPicture2 size={16} /> : <PanelRight size={16} />}
          </button>
          <button type="button" aria-label={t("将字幕移到聊天栏")} title={t("将字幕移到聊天栏")} onClick={onDock}><MessageSquare size={16} /></button>
          <strong>{t("实时字幕")}</strong>
          <span className="caption-head-actions">
            <button type="button" aria-label={t("字幕设置")} title={t("字幕设置")} onClick={onSettings}><Settings2 size={16} /></button>
            {!drawer && <button type="button" aria-label={t("最小化字幕")} title={t("最小化字幕")} onClick={() => setHidden(true)}><Minus size={16} /></button>}
          </span>
        </header>
        {busy && <p className="caption-status" role="status">{state.status === "downloading" ? t("加载模型… {name}", { name: state.detail }) : t("启动中…")}</p>}
        {state.status === "error" && <p className="caption-status caption-error" role="status">{t("字幕出错")}</p>}
        <CaptionTimeline roomId={roomId} selfId={selfId} />
        {!drawer && <button type="button" className="caption-resize" aria-label={t("调整字幕框大小")}
          title={t("调整字幕框大小")} onPointerDown={event => begin(event, "resize")} {...pointerEvents}
          onKeyDown={event => {
            const rect = panelRef.current?.getBoundingClientRect();
            const dx = event.key === "ArrowLeft" ? -16 : event.key === "ArrowRight" ? 16 : 0;
            const dy = event.key === "ArrowUp" ? -16 : event.key === "ArrowDown" ? 16 : 0;
            if (!rect || !(dx || dy)) return;
            event.preventDefault();
            resize(rect, dx, dy);
          }}><Grip size={15} /></button>}
      </section>
    </div>
  </div>;
}
