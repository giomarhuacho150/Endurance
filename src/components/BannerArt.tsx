import { memo, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import {
  CENTER_FRAME,
  HD_ART,
  clampFrame,
  computeBannerDrawRect,
  getBannerSafeArea,
  type BannerFrame,
} from "../lib/bannerCatalog";

const aspectCache = new Map<string, number>();

// Only the boot artwork is pinned. Editors continue to load the gallery on demand.
const warmImages = new Map<string, HTMLImageElement>();
export function warmArtwork(src: string) {
  if (warmImages.has(src)) return;
  const image = new Image();
  warmImages.set(src, image);
  image.src = src;
  void image.decode().then(() => {
    if (image.naturalHeight) aspectCache.set(src, image.naturalWidth / image.naturalHeight);
  }).catch(() => warmImages.delete(src));
}

// A fixed, centered crop needs no layout read or ResizeObserver on reveal.
// Center the safe band of the image in a box enlarged by the same ratio.
export const EmptyStateArt = memo(function EmptyStateArt({ src }: { src: string }) {
  const safe = getBannerSafeArea(src);
  return (
    <img
      alt=""
      src={src}
      draggable={false}
      decoding="sync"
      loading="eager"
      className="pointer-events-none absolute left-0 w-full object-cover select-none"
      style={{
        top: `${-100 * safe.top / safe.height}%`,
        height: `${100 / safe.height}%`,
        objectPosition: `center ${100 * (safe.top + safe.height / 2)}%`,
      }}
    />
  );
});

export const BannerArt = memo(function BannerArt({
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
  const [image, setImage] = useState<{ src: string; aspect: number }>();
  const drag = useRef<{ x: number; y: number; frame: BannerFrame } | null>(
    null,
  );

  useLayoutEffect(() => {
    const node = box.current!;
    const measure = ({ width, height }: DOMRectReadOnly) => {
      if (!width || !height) return;
      setSize((prev) => prev.width === width && prev.height === height
        ? prev : { width, height });
    };
    measure(node.getBoundingClientRect());
    const observer = new ResizeObserver(([entry]) => measure(entry.contentRect));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const safe = getBannerSafeArea(src);
  const hd = HD_ART.get(src);
  const activeAspect = hd ? hd.width / hd.height : image?.src === src ? image.aspect : aspectCache.get(src);
  const { x, y, width, height, dx, dy } = computeBannerDrawRect(
    size.width,
    size.height,
    activeAspect ?? 16 / 9,
    frame,
    safe,
  );
  const measured = !!activeAspect && size.width > 0 && size.height > 0;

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
        decoding="sync"
        loading="eager"
        className="absolute top-0 left-0 max-w-none origin-top-left"
        onLoad={(e) => {
          const nw = e.currentTarget.naturalWidth;
          const nh = e.currentTarget.naturalHeight;
          if (nw > 0 && nh > 0) {
            const aspect = nw / nh;
            aspectCache.set(src, aspect);
            if (activeAspect !== aspect) setImage({ src, aspect });
          }
        }}
        style={measured ? {
          width: width / frame.zoom,
          height: height / frame.zoom,
          transform: `translate3d(${x}px,${y}px,0) scale(${frame.zoom})`,
        } : {
          width: "100%",
          height: `${100 / safe.height}%`,
          top: `${-100 * safe.top / safe.height}%`,
          objectFit: "cover",
          objectPosition: safe.top ? "bottom" : "top",
        }}
      />
    </div>
  );
});

// These subjects share a vertical band with the logo. Right-aligning a
// 128% wide box cuts at least 175px off the left of the 800px originals,
// keeping both the dragon's horns and the mage at the foot of the portal.
const focalCrops = {
  dragon: "h-full w-[128%] object-[70%_top]",
  mage: "h-full w-[128%] object-[42%_bottom]",
  castle: "h-[140%] w-full object-[47%_top]",
};

// Static card art uses the same logo-free area, without observers or drag state.
export const CardArt = memo(function CardArt({
  src,
  className = "",
  crop,
  loading = "eager",
  onLoad,
  onError,
}: {
  src: string;
  className?: string;
  loading?: "eager" | "lazy";
  crop?: keyof typeof focalCrops;
  onLoad?: () => void;
  onError?: () => void;
}) {
  const safe = getBannerSafeArea(src);
  const hd = HD_ART.get(src);
  return (
    <span
      aria-hidden
      style={hd ? { containerType: "size" } : undefined}
      className={
        "pointer-events-none absolute inset-0 overflow-hidden " + className
      }
    >
      <img
        src={src}
        alt=""
        draggable={false}
        loading={loading}
        decoding={loading === "eager" && src.startsWith("/assets/") ? "sync" : "async"}
        onLoad={onLoad}
        onError={onError}
        className={hd ? "server-art absolute top-1/2 h-auto max-w-none" : crop
          ? "absolute top-0 right-0 max-w-none object-cover " + focalCrops[crop]
          : "h-full w-full object-cover"}
        style={hd ? {
          "--safe-width": `${100 * hd.width / hd.safeHeight}cqh`,
          "--focus": hd.landscapeFocus,
          transform: `translateY(${-50 * safe.height}%)`,
        } as CSSProperties : crop ? undefined : {
          transform: "scale(" + 1 / safe.height + ")",
          transformOrigin: safe.top ? "bottom" : "top",
          objectPosition: safe.top ? "bottom" : "top",
        }}
      />
    </span>
  );
});
