import { useEffect, useRef } from "react";

// A twisted wire torus, projected onto the room card at its rendered size.
export function MeshArt() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    function draw() {
      if (!canvas) return;
      const { width: w, height: h } = canvas.getBoundingClientRect();
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.strokeStyle = getComputedStyle(canvas).getPropertyValue("--k-primary").trim();
      ctx.scale(ratio, ratio);
      const scale = Math.min(w * 0.34, h * 0.365);
      const tau = Math.PI * 2;
      const project = (a: number, b: number) => {
        const tube = 0.38 + 0.085 * Math.sin(3 * a + b);
        const t = b + 1.8 * a;
        const radius = 1 + tube * Math.cos(t);
        const x = radius * Math.cos(a), y = radius * Math.sin(a);
        const z = tube * Math.sin(t) + 0.24 * Math.sin(2 * a);
        const tilt = y * 0.56 - z * 0.83;
        const depth = y * 0.83 + z * 0.56;
        return { x: w * 0.54 + scale * (x * 0.76 - tilt * 0.65), y: h * 0.53 + scale * (x * 0.65 + tilt * 0.76), depth };
      };
      for (let i = 0; i < 128; i++) {
        const a = i * tau / 128;
        for (let j = 0; j < 42; j++) {
          const b = j * tau / 42, p = project(a, b), q = project(a, b + tau / 42);
          const light = Math.max(0.05, Math.min(1, 0.54 + p.depth * 0.33 + 0.17 * Math.sin(a - 1)));
          ctx.globalAlpha = 0.12 + light * 0.62;
          ctx.lineWidth = 0.85;
          ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
        }
      }
    }
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-k-style"] });
    return () => { observer.disconnect(); theme.disconnect(); };
  }, []);
  return <canvas ref={ref} className="mesh-art" aria-hidden="true" />;
}
