"use client";

import { useEffect, useRef } from "react";

/// Quiet golden ripples and a soft halo behind the home hero. Static under reduced motion; pauses while the tab is hidden.
export function Ripple() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let t = 0;

    const size = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = canvas.clientWidth * dpr;
      canvas.height = canvas.clientHeight * dpr;
    };
    const draw = () => {
      const { width: w, height: h } = canvas;
      const dpr = window.devicePixelRatio || 1;
      ctx.clearRect(0, 0, w, h);
      const cx = w * 0.55;
      const cy = h * 0.5;
      const max = Math.min(w, h) * 0.62;
      // soft halo at the centre of the well
      const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, max * 0.55);
      glow.addColorStop(0, "rgba(247, 227, 174, 0.16)");
      glow.addColorStop(1, "rgba(247, 227, 174, 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);
      // golden ripples spreading across the surface
      const rings = 9;
      for (let i = 0; i < rings; i++) {
        const p = (i / rings + t) % 1;
        ctx.beginPath();
        ctx.ellipse(cx, cy, p * max, p * max * 0.4, 0, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(230, 196, 122, ${(1 - p) * 0.38})`;
        ctx.lineWidth = 1.1 * dpr;
        ctx.stroke();
      }
    };
    const loop = () => {
      t = (t + 0.0016) % 1;
      draw();
      raf = requestAnimationFrame(loop);
    };
    const onVisibility = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden && !reduce) raf = requestAnimationFrame(loop);
    };

    size();
    if (reduce) draw();
    else raf = requestAnimationFrame(loop);
    window.addEventListener("resize", size);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", size);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return <canvas ref={ref} className="hero-canvas" aria-hidden />;
}
