import { useLayoutEffect, useRef, useState } from "react";
import {
  CENTER_FRAME,
  clampFrame,
  type BannerFrame,
} from "../lib/profileShowcase";

// The bundled paintings reserve one corner for the logo. Limit the source
// rectangle before computing cover, so even dragging to an edge stays inside it.
function safeArea(src: string) {
  const match = /\/banners\/banner-(\d+)\.jpg$/.exec(src);
  if (!match) return { top: 0, height: 1 };
  return { top: ["21", "24"].includes(match[1]) ? 0.28 : 0, height: 0.72 };
}

export function BannerArt({
  src,
  frame = CENTER_FRAME,
  onFrame,
}: {
  src: string;
  frame?: BannerFrame;
  onFrame?: (frame: BannerFrame) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [image, setImage] = useState({ src: "", aspect: 1 });
  const drag = useRef<{ x: number; y: number; frame: BannerFrame } | null>(
    null,
  );
  useLayoutEffect(() => {
    const node = box.current!;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize({ width, height });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const safe = safeArea(src);
  const height = Math.max(size.width / image.aspect, size.height / safe.height);
  const width = height * image.aspect;
  const dx = Math.max(0, width * frame.zoom - size.width);
  const dy = Math.max(0, height * safe.height * frame.zoom - size.height);
  const x = (-dx * frame.x) / 100;
  const y = (-dy * frame.y) / 100 - height * safe.top * frame.zoom;
  return (
    <div
      ref={box}
      className={
        "absolute inset-0 overflow-hidden select-none " +
        (onFrame
          ? "touch-none cursor-grab active:cursor-grabbing"
          : "pointer-events-none")
      }
      onPointerDown={(e) => {
        if (!onFrame || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY, frame };
      }}
      onPointerMove={(e) => {
        const start = drag.current;
        if (
          !start ||
          !onFrame ||
          !e.currentTarget.hasPointerCapture(e.pointerId)
        )
          return;
        onFrame(
          clampFrame({
            ...frame,
            x:
              dx > 1
                ? start.frame.x - ((e.clientX - start.x) * 100) / dx
                : start.frame.x,
            y:
              dy > 1
                ? start.frame.y - ((e.clientY - start.y) * 100) / dy
                : start.frame.y,
          }),
        );
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
    >
      <img
        alt=""
        src={src}
        draggable={false}
        decoding="async"
        className="absolute top-0 left-0 max-w-none origin-top-left"
        onLoad={(e) =>
          setImage({
            src,
            aspect:
              e.currentTarget.naturalWidth / e.currentTarget.naturalHeight,
          })
        }
        style={{
          width,
          height,
          visibility: image.src === src ? "visible" : "hidden",
          transform: `translate3d(${x}px,${y}px,0) scale(${frame.zoom})`,
        }}
      />
    </div>
  );
}

// Static card art uses the same logo-free area, without observers or drag state.
export function CardArt({
  src,
  className = "",
  onLoad,
  onError,
}: {
  src: string;
  className?: string;
  onLoad?: () => void;
  onError?: () => void;
}) {
  const safe = safeArea(src);
  return (
    <span
      aria-hidden
      className={
        "pointer-events-none absolute inset-0 overflow-hidden " + className
      }
    >
      <img
        src={src}
        alt=""
        draggable={false}
        decoding="async"
        onLoad={onLoad}
        onError={onError}
        className="h-full w-full object-cover"
        style={{
          transform: "scale(" + 1 / safe.height + ")",
          transformOrigin: safe.top ? "bottom" : "top",
          objectPosition: safe.top ? "bottom" : "top",
        }}
      />
    </span>
  );
}
