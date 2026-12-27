import { useEffect, useState } from "react";
import type { ChestRarity } from "../lib/session";

export interface ChestRarityVisual {
  rarity: ChestRarity;
  assetSrc: string;
  color: string;
  accent: string;
  frameCls: string;
  glowStyle: string;
  imgFilter: string;
}

const CHEST_VISUALS: Record<ChestRarity, ChestRarityVisual> = {
  green: {
    rarity: "green",
    assetSrc: "/assets/chests/chest-green.png",
    color: "#34D399",
    accent: "#6EE7B7",
    frameCls:
      "border-emerald-400/35 shadow-[0_6px_20px_rgba(16,185,129,0.16),inset_0_1px_0_rgba(110,231,183,0.18)]",
    glowStyle:
      "radial-gradient(circle at 50% 55%, rgba(52,211,153,0.18), rgba(14,14,18,0.96) 72%)",
    imgFilter: "drop-shadow(0 4px 10px rgba(16,185,129,0.28))",
  },
  blue: {
    rarity: "blue",
    assetSrc: "/assets/chests/chest-blue.png",
    color: "#38BDF8",
    accent: "#7DD3FC",
    frameCls:
      "border-sky-400/38 shadow-[0_6px_20px_rgba(56,189,248,0.18),inset_0_1px_0_rgba(125,211,252,0.2)]",
    glowStyle:
      "radial-gradient(circle at 50% 55%, rgba(56,189,248,0.2), rgba(14,14,18,0.96) 72%)",
    imgFilter: "drop-shadow(0 4px 10px rgba(56,189,248,0.3))",
  },
  purple: {
    rarity: "purple",
    assetSrc: "/assets/chests/chest-purple.png",
    color: "#C084FC",
    accent: "#E9D5FF",
    frameCls:
      "border-purple-400/42 shadow-[0_6px_22px_rgba(192,132,252,0.22),inset_0_1px_0_rgba(233,213,255,0.22)]",
    glowStyle:
      "radial-gradient(circle at 50% 55%, rgba(192,132,252,0.22), rgba(14,14,18,0.96) 72%)",
    imgFilter: "drop-shadow(0 4px 11px rgba(192,132,252,0.34))",
  },
  gold: {
    rarity: "gold",
    assetSrc: "/assets/chests/chest-gold.png",
    color: "#F5B841",
    accent: "#FDE68A",
    frameCls:
      "border-amber-400/45 shadow-[0_6px_24px_rgba(245,184,65,0.26),inset_0_1px_0_rgba(253,230,138,0.26)]",
    glowStyle:
      "radial-gradient(circle at 50% 55%, rgba(245,184,65,0.24), rgba(14,14,18,0.96) 72%)",
    imgFilter: "drop-shadow(0 4px 12px rgba(245,184,65,0.38))",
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
      <path
        d="M6.5 16.5C6.5 11.8 10.2 8.5 15 8.5H25C29.8 8.5 33.5 11.8 33.5 16.5V19H6.5V16.5Z"
        fill={color}
        fillOpacity="0.28"
        stroke={accent}
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      <path
        d="M7.5 19H32.5V28.5C32.5 30.7 30.7 32.5 28.5 32.5H11.5C9.3 32.5 7.5 30.7 7.5 28.5V19Z"
        fill={color}
        fillOpacity="0.16"
        stroke={color}
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      <path
        d="M13 8.8V32.2M27 8.8V32.2"
        stroke={accent}
        strokeOpacity="0.7"
        strokeWidth="2"
      />
      <rect
        x="16.5"
        y="15.5"
        width="7"
        height="8"
        rx="2"
        fill="#09090B"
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
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [rarity]);

  const fallbackColor = color ?? visual.color;
  const fallbackAccent = accent ?? visual.accent;

  if (!framed) {
    if (failed) {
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
        src={visual.assetSrc}
        alt={alt ?? `${rarity} chest`}
        width={size}
        height={size}
        draggable={false}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        style={{ width: size, height: size, filter: visual.imgFilter }}
        className={`shrink-0 scale-[1.22] object-contain select-none ${className}`}
      />
    );
  }

  return (
    <div
      style={{
        width: size,
        height: size,
        background: visual.glowStyle,
      }}
      className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-[#0E0E12] ${visual.frameCls} ${className}`}
    >
      {!failed ? (
        <img
          src={visual.assetSrc}
          alt={alt ?? `${rarity} chest`}
          width={size}
          height={size}
          draggable={false}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          style={{ filter: visual.imgFilter }}
          className="relative z-10 h-full w-full scale-[1.26] object-contain select-none"
        />
      ) : (
        <div className="relative z-10 flex items-center justify-center">
          <FallbackChestSvg
            color={fallbackColor}
            accent={fallbackAccent}
            size={Math.round(size * 0.68)}
          />
        </div>
      )}
    </div>
  );
}
