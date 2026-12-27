import { useEffect, useState } from "react";
import { buildAlbionItemIconUrl } from "./AlbionItemIcon";
import type { ChestRarity } from "../lib/session";

export interface ChestRarityVisual {
  rarity: ChestRarity;
  candidates: readonly string[];
  quality: number;
  color: string;
  accent: string;
  frameCls: string;
  bgStyle: string;
  auraStyle: string;
  imgFilter: string;
  overlayTint?: string;
}

const CHEST_VISUALS: Record<ChestRarity, ChestRarityVisual> = {
  green: {
    rarity: "green",
    candidates: ["T3_FURNITUREITEM_CHEST", "T2_FURNITUREITEM_CHEST"],
    quality: 1,
    color: "#34D399",
    accent: "#6EE7B7",
    frameCls:
      "border-emerald-400/45 border-t-emerald-200/70 shadow-[0_6px_22px_rgba(16,185,129,0.22),inset_0_1px_0_rgba(167,243,208,0.28)]",
    bgStyle:
      "radial-gradient(circle at 50% 35%, rgba(52,211,153,0.24), rgba(11,20,16,0.92) 74%)",
    auraStyle:
      "radial-gradient(circle at 50% 60%, rgba(52,211,153,0.34), transparent 72%)",
    imgFilter:
      "saturate(1.12) contrast(1.04) drop-shadow(0 3px 8px rgba(16,185,129,0.38))",
  },
  blue: {
    rarity: "blue",
    candidates: ["T4_FURNITUREITEM_CHEST", "T3_FURNITUREITEM_CHEST"],
    quality: 1,
    color: "#38BDF8",
    accent: "#7DD3FC",
    frameCls:
      "border-sky-400/45 border-t-sky-200/75 shadow-[0_6px_22px_rgba(56,189,248,0.24),inset_0_1px_0_rgba(186,230,253,0.28)]",
    bgStyle:
      "radial-gradient(circle at 50% 35%, rgba(56,189,248,0.26), rgba(11,18,28,0.94) 74%)",
    auraStyle:
      "radial-gradient(circle at 50% 60%, rgba(56,189,248,0.36), transparent 72%)",
    imgFilter:
      "saturate(1.16) contrast(1.04) drop-shadow(0 3px 9px rgba(56,189,248,0.42))",
  },
  purple: {
    rarity: "purple",
    candidates: ["T5_FURNITUREITEM_CHEST", "T4_FURNITUREITEM_CHEST"],
    quality: 3,
    color: "#C084FC",
    accent: "#E9D5FF",
    frameCls:
      "border-purple-400/50 border-t-fuchsia-200/75 shadow-[0_6px_24px_rgba(192,132,252,0.28),inset_0_1px_0_rgba(245,208,254,0.3)]",
    bgStyle:
      "radial-gradient(circle at 50% 35%, rgba(192,132,252,0.3), rgba(22,12,32,0.94) 74%)",
    auraStyle:
      "radial-gradient(circle at 50% 60%, rgba(192,132,252,0.44), transparent 72%)",
    imgFilter:
      "hue-rotate(-14deg) saturate(1.25) contrast(1.06) drop-shadow(0 3px 10px rgba(192,132,252,0.5))",
    overlayTint:
      "radial-gradient(circle at 50% 45%, rgba(192,132,252,0.26), rgba(147,51,234,0.12) 65%, transparent 100%)",
  },
  gold: {
    rarity: "gold",
    // Verified authentic Albion treasure chest rendered with Quality 5 (Masterpiece golden frame).
    candidates: ["T5_FURNITUREITEM_CHEST", "T4_FURNITUREITEM_CHEST"],
    quality: 5,
    color: "#F5B841",
    accent: "#FDE68A",
    frameCls:
      "border-amber-400/55 border-t-yellow-200/85 shadow-[0_6px_26px_rgba(245,184,65,0.36),inset_0_1px_0_rgba(254,240,138,0.4)]",
    bgStyle:
      "radial-gradient(circle at 50% 35%, rgba(245,184,65,0.34), rgba(28,20,9,0.95) 74%)",
    auraStyle:
      "radial-gradient(circle at 50% 60%, rgba(245,184,65,0.52), transparent 72%)",
    imgFilter:
      "saturate(1.28) contrast(1.06) brightness(1.05) drop-shadow(0 3px 12px rgba(245,184,65,0.58))",
    overlayTint:
      "radial-gradient(circle at 50% 45%, rgba(251,191,36,0.24), rgba(217,119,6,0.08) 65%, transparent 100%)",
  },
};

export interface ChestIconProps {
  rarity?: ChestRarity;
  color?: string;
  accent?: string;
  size?: number;
  framed?: boolean;
  alt?: string;
  className?: string;
}

function FallbackChestSvg({
  color,
  accent,
  size,
}: {
  color: string;
  accent: string;
  size: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      {/* Lid body */}
      <path
        d="M6.5 16.5C6.5 11.8 10.2 8.5 15 8.5H25C29.8 8.5 33.5 11.8 33.5 16.5V19H6.5V16.5Z"
        fill={color}
        fillOpacity="0.32"
        stroke={accent}
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      {/* Main box */}
      <path
        d="M7.5 19H32.5V28.5C32.5 30.7 30.7 32.5 28.5 32.5H11.5C9.3 32.5 7.5 30.7 7.5 28.5V19Z"
        fill={color}
        fillOpacity="0.18"
        stroke={color}
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      {/* Reinforcing bands */}
      <path
        d="M13 8.8V32.2M27 8.8V32.2"
        stroke={accent}
        strokeOpacity="0.7"
        strokeWidth="2"
      />
      {/* Clasp & jewel */}
      <rect
        x="16.5"
        y="15.5"
        width="7"
        height="8"
        rx="2"
        fill="#0A0A0E"
        stroke={accent}
        strokeWidth="1.9"
      />
      <circle cx="20" cy="19.5" r="1.9" fill={accent} />
    </svg>
  );
}

export function ChestIcon({
  rarity = "gold",
  color,
  accent,
  size = 48,
  framed = true,
  alt,
  className = "",
}: ChestIconProps) {
  const visual = CHEST_VISUALS[rarity];
  const [candidateIdx, setCandidateIdx] = useState(0);

  useEffect(() => {
    setCandidateIdx(0);
  }, [rarity]);

  const itemId = visual.candidates[candidateIdx];
  const src = itemId ? buildAlbionItemIconUrl(itemId, visual.quality, 128) : null;
  const fallbackColor = color ?? visual.color;
  const fallbackAccent = accent ?? visual.accent;
  const innerSize = framed ? Math.max(20, Math.round(size * 0.86)) : size;

  if (!framed) {
    if (!src) {
      return (
        <span
          style={{ width: size, height: size }}
          className={`inline-flex shrink-0 items-center justify-center ${className}`}
        >
          <FallbackChestSvg
            color={fallbackColor}
            accent={fallbackAccent}
            size={size}
          />
        </span>
      );
    }
    return (
      <img
        src={src}
        alt={alt ?? `${rarity} chest`}
        width={size}
        height={size}
        loading="lazy"
        decoding="async"
        onError={() => setCandidateIdx((i) => i + 1)}
        style={{ width: size, height: size, filter: visual.imgFilter }}
        className={`shrink-0 object-contain ${className}`}
      />
    );
  }

  return (
    <div
      style={{
        width: size,
        height: size,
        background: visual.bgStyle,
      }}
      className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-xl border ${visual.frameCls} ${className}`}
    >
      {/* Subtle bottom radial aura */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{ background: visual.auraStyle }}
      />

      {src ? (
        <img
          src={src}
          alt={alt ?? `${rarity} chest`}
          width={innerSize}
          height={innerSize}
          loading="lazy"
          decoding="async"
          onError={() => setCandidateIdx((i) => i + 1)}
          style={{
            width: innerSize,
            height: innerSize,
            filter: visual.imgFilter,
          }}
          className="relative z-10 scale-[1.08] object-contain"
        />
      ) : (
        <div className="relative z-10 flex items-center justify-center">
          <FallbackChestSvg
            color={fallbackColor}
            accent={fallbackAccent}
            size={Math.round(size * 0.72)}
          />
        </div>
      )}

      {/* Optional rarity color glaze (especially helpful for purple/gold) */}
      {visual.overlayTint && src && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-20 mix-blend-color"
          style={{ background: visual.overlayTint }}
        />
      )}
    </div>
  );
}
