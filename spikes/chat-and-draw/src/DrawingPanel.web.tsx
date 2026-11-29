/**
 * The drawing panel in a browser: an HTML canvas with pointer events.
 *
 * This file and DrawingPanel.native.tsx are the only places that differ between phone and web.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { colors, landmarks, start } from "./map.ts";
import { begin, type Drawing, extend, toFraction } from "./strokes.ts";

export interface DrawingPanelProps {
  drawing: Drawing;
  onChange(next: Drawing): void;
  /** How long it took from a finger or mouse moving to its point being drawn, in ms. */
  onLag(ms: number): void;
}

export function DrawingPanel({ drawing, onChange, onLag }: DrawingPanelProps) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const stroke = useRef<{ startedAt: number } | null>(null);
  const inputAt = useRef<number | null>(null);
  // The newest drawing, for pointer events that arrive before React has drawn the last one.
  const latest = useRef(drawing);
  latest.current = drawing;

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      setSize({ width: element.clientWidth, height: element.clientHeight });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context || size.width === 0) return;
    const ratio = window.devicePixelRatio || 1;
    element.width = size.width * ratio;
    element.height = size.height * ratio;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);

    context.fillStyle = colors.paper;
    context.fillRect(0, 0, size.width, size.height);
    context.fillStyle = colors.ink;
    context.font = "14px system-ui, sans-serif";
    context.textAlign = "center";
    for (const place of landmarks) {
      context.strokeStyle = colors.ink;
      context.lineWidth = 1.5;
      context.strokeRect(place.x * size.width - 12, place.y * size.height - 12, 24, 24);
      context.fillText(place.name, place.x * size.width, place.y * size.height + 32);
    }
    context.beginPath();
    context.arc(start.x * size.width, start.y * size.height, 5, 0, Math.PI * 2);
    context.fill();
    context.fillText(start.name, start.x * size.width, start.y * size.height - 12);

    context.strokeStyle = colors.line;
    context.lineWidth = 3;
    context.lineCap = "round";
    context.lineJoin = "round";
    for (const points of drawing.strokes) {
      context.beginPath();
      points.forEach((point, index) => {
        const x = point.x * size.width;
        const y = point.y * size.height;
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      // A single tap is a dot.
      if (points.length === 1 && points[0]) {
        context.lineTo(points[0].x * size.width + 0.1, points[0].y * size.height);
      }
      context.stroke();
    }

    if (inputAt.current !== null) {
      onLag(performance.now() - inputAt.current);
      inputAt.current = null;
    }
  }, [drawing, size, onLag]);

  function point(event: React.PointerEvent<HTMLCanvasElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    return toFraction(
      event.clientX - bounds.left,
      event.clientY - bounds.top,
      bounds.width,
      bounds.height,
    );
  }

  return (
    <div ref={box} style={{ flex: 1, minHeight: 0, border: `1px solid ${colors.edge}` }}>
      <canvas
        ref={canvas}
        // Without this, a phone's browser scrolls or zooms the page instead of drawing.
        style={{ width: "100%", height: "100%", display: "block", touchAction: "none" }}
        onPointerDown={(event) => {
          // Keeps the stroke going when the pointer leaves the canvas.
          event.currentTarget.setPointerCapture(event.pointerId);
          stroke.current = { startedAt: performance.now() };
          inputAt.current = performance.now();
          onChange(begin(latest.current, { ...point(event), t: 0 }));
        }}
        onPointerMove={(event) => {
          if (!stroke.current) return;
          const now = performance.now();
          inputAt.current ??= event.timeStamp;
          const next = extend(latest.current, {
            ...point(event),
            t: now - stroke.current.startedAt,
          });
          latest.current = next;
          onChange(next);
        }}
        onPointerUp={() => {
          stroke.current = null;
        }}
        onPointerCancel={() => {
          stroke.current = null;
        }}
      />
    </div>
  );
}
