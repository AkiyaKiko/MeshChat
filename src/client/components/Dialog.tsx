import { useI18n } from "../i18n";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "./ui/Button";
import { motionProps } from "../lib/komponents-motion";

export function Dialog({ title, onClose, children, wide = false }: { title: string; onClose(): void; children: ReactNode; wide?: boolean }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    window.dispatchEvent(new Event("meshchat:dialog"));
    return () => { dialog?.close(); window.dispatchEvent(new Event("meshchat:dialog")); };
  }, []);
  return <dialog className={wide ? "dialog wide-dialog" : "dialog"} {...motionProps({ motion: "zoom", motionDuration: 180 })}
    ref={ref} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={e => { if (e.target === ref.current) { const b = e.currentTarget.getBoundingClientRect(); if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) onClose(); } }}>
    <div className="dialog-head"><h2 id={titleId}>{title}</h2><Button type="button" size="icon" variant="ghost" aria-label={t("关闭弹窗")} onClick={onClose}><X /></Button></div>
    {children}
  </dialog>;
}
