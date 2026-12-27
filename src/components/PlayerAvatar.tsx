import { useId } from "react";
import {
  deterministicAlbionAvatar,
  isPlainCircleAlbionAvatar,
  isRingedAlbionAvatar,
  normalizeAvatarFrame,
  playerInitials,
} from "../lib/avatar";
import type { AvatarFrameId } from "../types/pandora";

interface PlayerAvatarProps {
  src: string | null | undefined;
  playerName?: string | null;
  frame?: AvatarFrameId | null;
  alt?: string;
  size?: number;
  className?: string;
}

function AvatarRankFrameSvg({ frame }: { frame: Exclude<AvatarFrameId, "none"> }) {
  const uid = useId().replace(/:/g, "");

  if (frame === "crystal" || frame === "top3" || frame === "top2" || frame === "top1") {
    const rankNum =
      frame === "top1" ? "1" : frame === "top2" ? "2" : frame === "top3" ? "3" : null;
    const strokeBright =
      frame === "top1"
        ? "#E0F2FE"
        : frame === "top2"
          ? "#BAE6FD"
          : "#7DD3FC";
    const gradTop =
      frame === "top1"
        ? "#E0F2FE"
        : frame === "top2"
          ? "#7DD3FC"
          : "#38BDF8";
    const gradMid =
      frame === "top1"
        ? "#38BDF8"
        : frame === "top2"
          ? "#0EA5E9"
          : "#0284C7";
    const gradBot = "#0C4A6E";

    return (
      <svg
        viewBox="0 0 120 120"
        className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`cr-ring-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={gradTop} />
            <stop offset="50%" stopColor={gradMid} />
            <stop offset="100%" stopColor={gradBot} />
          </linearGradient>
          <linearGradient id={`cr-bevel-${uid}`} x1="50%" y1="0%" x2="50%" y2="100%">
            <stop offset="0%" stopColor={strokeBright} stopOpacity="0.95" />
            <stop offset="100%" stopColor="#0284C7" stopOpacity="0.65" />
          </linearGradient>
          <filter id={`cr-glow-${uid}`} x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="0" dy="2" stdDeviation="2.4" floodColor="#38BDF8" floodOpacity="0.45" />
          </filter>
        </defs>

        {/* Outer metallic dark bevel */}
        <circle
          cx="60"
          cy="58"
          r="49"
          fill="none"
          stroke="#0B1220"
          strokeWidth="10.5"
        />
        {/* Primary faceted crystal ring */}
        <circle
          cx="60"
          cy="58"
          r="48.5"
          fill="none"
          stroke={`url(#cr-ring-${uid})`}
          strokeWidth="7.5"
          filter={`url(#cr-glow-${uid})`}
        />
        {/* Crisp inner & outer specular edges */}
        <circle
          cx="60"
          cy="58"
          r="44.2"
          fill="none"
          stroke={`url(#cr-bevel-${uid})`}
          strokeWidth="1.4"
        />
        <circle
          cx="60"
          cy="58"
          r="52.4"
          fill="none"
          stroke="#0F172A"
          strokeWidth="1.5"
        />

        {/* Subtle crystalline rivets at 10, 2, 4, 8 o'clock */}
        {[
          [22, 34],
          [98, 34],
          [16, 62],
          [104, 62],
        ].map(([cx, cy], i) => (
          <circle
            key={i}
            cx={cx}
            cy={cy}
            r="2.1"
            fill={strokeBright}
            stroke="#0C4A6E"
            strokeWidth="1"
          />
        ))}

        {/* Top apex crystal gem for Top 1 / Top 2 */}
        {(frame === "top1" || frame === "top2") && (
          <polygon
            points="60,2 67,11 60,18 53,11"
            fill={strokeBright}
            stroke="#0369A1"
            strokeWidth="1.4"
            filter={`url(#cr-glow-${uid})`}
          />
        )}

        {/* Bottom crystal wing blades for Top 1-3 */}
        {rankNum && (
          <g filter={`url(#cr-glow-${uid})`}>
            <polygon
              points="31,96 46,93 48,107 26,105"
              fill={`url(#cr-ring-${uid})`}
              stroke="#0B1220"
              strokeWidth="1.4"
            />
            <polygon
              points="89,96 74,93 72,107 94,105"
              fill={`url(#cr-ring-${uid})`}
              stroke="#0B1220"
              strokeWidth="1.4"
            />
          </g>
        )}

        {/* Bottom central crystal crest */}
        {rankNum ? (
          <g filter={`url(#cr-glow-${uid})`}>
            <polygon
              points="60,86 74,96 69,113 60,117 51,113 46,96"
              fill="#0B1220"
              stroke={strokeBright}
              strokeWidth="2"
            />
            <polygon
              points="60,89 71,97 67,111 60,114 53,111 49,97"
              fill={`url(#cr-ring-${uid})`}
              opacity="0.92"
            />
            <text
              x="60"
              y="107.5"
              textAnchor="middle"
              fill="#FFFFFF"
              fontSize="15"
              fontWeight="800"
              fontFamily="Inter, system-ui, sans-serif"
            >
              {rankNum}
            </text>
          </g>
        ) : (
          <g filter={`url(#cr-glow-${uid})`}>
            <polygon
              points="60,91 70,104 60,117 50,104"
              fill={`url(#cr-ring-${uid})`}
              stroke="#0B1220"
              strokeWidth="1.8"
            />
            <polygon
              points="60,96 65.5,104 60,112 54.5,104"
              fill="#E0F2FE"
              opacity="0.9"
            />
          </g>
        )}
      </svg>
    );
  }

  if (frame === "gold") {
    return (
      <svg
        viewBox="0 0 120 120"
        className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`gd-ring-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FEF08A" />
            <stop offset="45%" stopColor="#F59E0B" />
            <stop offset="100%" stopColor="#92400E" />
          </linearGradient>
          <linearGradient id={`gd-gem-${uid}`} x1="50%" y1="0%" x2="50%" y2="100%">
            <stop offset="0%" stopColor="#BAE6FD" />
            <stop offset="100%" stopColor="#0284C7" />
          </linearGradient>
          <filter id={`gd-glow-${uid}`} x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="0" dy="2" stdDeviation="2.4" floodColor="#F59E0B" floodOpacity="0.4" />
          </filter>
        </defs>

        {/* Subtle golden side wings */}
        <path
          d="M17 37 L5 24 L25 26 L34 36 Z"
          fill={`url(#gd-ring-${uid})`}
          stroke="#1C1917"
          strokeWidth="1.5"
        />
        <path
          d="M103 37 L115 24 L95 26 L86 36 Z"
          fill={`url(#gd-ring-${uid})`}
          stroke="#1C1917"
          strokeWidth="1.5"
        />

        {/* Dark iron backing + gilded ring */}
        <circle cx="60" cy="58" r="49" fill="none" stroke="#18120B" strokeWidth="10.5" />
        <circle
          cx="60"
          cy="58"
          r="48.5"
          fill="none"
          stroke={`url(#gd-ring-${uid})`}
          strokeWidth="7.2"
          filter={`url(#gd-glow-${uid})`}
        />
        <circle cx="60" cy="58" r="44.2" fill="none" stroke="#FDE68A" strokeOpacity="0.85" strokeWidth="1.4" />

        {/* Sapphire top apex diamond */}
        <polygon
          points="60,2 68,14 60,21 52,14"
          fill={`url(#gd-gem-${uid})`}
          stroke="#18120B"
          strokeWidth="1.5"
        />

        {/* Bottom golden chevron banner */}
        <polygon
          points="45,98 75,98 72,112 60,118 48,112"
          fill={`url(#gd-ring-${uid})`}
          stroke="#18120B"
          strokeWidth="1.6"
        />
        <polygon
          points="52,100 68,100 66,109 60,113 54,109"
          fill="#0C4A6E"
          stroke="#BAE6FD"
          strokeWidth="1"
        />
      </svg>
    );
  }

  // Crucible ("Crisol") — forged ember-bronze & crimson iron ring with arcane violet crest
  return (
    <svg
      viewBox="0 0 120 120"
      className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`cb-ring-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#FDBA74" />
          <stop offset="48%" stopColor="#EA580C" />
          <stop offset="100%" stopColor="#7F1D1D" />
        </linearGradient>
        <linearGradient id={`cb-gem-${uid}`} x1="50%" y1="0%" x2="50%" y2="100%">
          <stop offset="0%" stopColor="#C084FC" />
          <stop offset="100%" stopColor="#581C87" />
        </linearGradient>
        <filter id={`cb-glow-${uid}`} x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="2" stdDeviation="2.4" floodColor="#EA580C" floodOpacity="0.42" />
        </filter>
      </defs>

      {/* Forged iron shoulders */}
      <path
        d="M15 30 L28 22 L38 28 L24 44 Z"
        fill={`url(#cb-ring-${uid})`}
        stroke="#1C0D0A"
        strokeWidth="1.5"
      />
      <path
        d="M105 30 L92 22 L82 28 L96 44 Z"
        fill={`url(#cb-ring-${uid})`}
        stroke="#1C0D0A"
        strokeWidth="1.5"
      />

      {/* Ring */}
      <circle cx="60" cy="58" r="49" fill="none" stroke="#180D0A" strokeWidth="10.5" />
      <circle
        cx="60"
        cy="58"
        r="48.5"
        fill="none"
        stroke={`url(#cb-ring-${uid})`}
        strokeWidth="7.4"
        filter={`url(#cb-glow-${uid})`}
      />
      <circle cx="60" cy="58" r="44.2" fill="none" stroke="#FED7AA" strokeOpacity="0.8" strokeWidth="1.3" />

      {/* Bottom forged shield + arcane crucible crest */}
      <polygon
        points="47,94 73,94 69,111 60,118 51,111"
        fill={`url(#cb-ring-${uid})`}
        stroke="#180D0A"
        strokeWidth="1.7"
      />
      <polygon
        points="53,97 67,97 65,109 60,113 55,109"
        fill={`url(#cb-gem-${uid})`}
        stroke="#FDBA74"
        strokeWidth="1.1"
      />
    </svg>
  );
}

/**
 * Renders player avatars cleanly without boxy dark square corners:
 * - Official Albion ringed portraits (`/assets/avatars/avatar-06..11.png`) float framelessly
 *   at 1:1 scale with a soft drop shadow when no custom rank frame overrides them.
 * - Plain circular Albion portraits (`avatar-01..05`, `12..18`) and custom uploaded photos
 *   are masked into a crisp circle (`rounded-full object-cover`) so they sit cleanly on their
 *   own or centered snugly inside any chosen Albion rank frame (`Cristal`, `Top 3`, `Top 2`,
 *   `Top 1`, `Oro`, `Crisol`) with zero empty corner gaps.
 */
export function PlayerAvatar({
  src,
  playerName,
  frame,
  alt,
  size,
  className = "",
}: PlayerAvatarProps) {
  const resolved =
    src || (playerName ? deterministicAlbionAvatar(playerName) : null);
  const activeFrame = normalizeAvatarFrame(frame);
  const plainCircle = isPlainCircleAlbionAvatar(resolved);
  const preRinged = isRingedAlbionAvatar(resolved);

  const style = size ? { width: size, height: size } : undefined;

  if (!resolved) {
    return (
      <div
        style={style}
        className={`relative flex shrink-0 items-center justify-center rounded-full bg-[#181F2C] text-zinc-100 ring-1 ring-white/[0.14] ${className}`}
      >
        <span className="font-semibold">{playerInitials(playerName)}</span>
        {activeFrame !== "none" && <AvatarRankFrameSvg frame={activeFrame} />}
      </div>
    );
  }

  // Case 1: Custom rank frame selected -> mask photo snugly inside the circular aperture (74% inner diameter centered at y=48.3%)
  if (activeFrame !== "none") {
    const innerImgCls = plainCircle
      ? "h-full w-full scale-[2.02] object-contain object-center select-none"
      : preRinged
        ? "h-full w-full scale-[1.82] translate-y-[3%] object-contain object-center select-none"
        : "h-full w-full object-cover object-center select-none";

    return (
      <div
        style={style}
        className={`relative inline-flex shrink-0 items-center justify-center bg-transparent drop-shadow-[0_6px_14px_rgba(0,0,0,0.62)] ${className}`}
      >
        <div
          className="absolute overflow-hidden rounded-full bg-[#121721]"
          style={{
            width: "75%",
            height: "75%",
            top: "10.8%",
            left: "12.5%",
          }}
        >
          <img
            src={resolved}
            alt={alt ?? playerName ?? "Player"}
            draggable={false}
            className={innerImgCls}
          />
        </div>
        <AvatarRankFrameSvg frame={activeFrame} />
      </div>
    );
  }

  // Case 2: Frameless pre-ringed official Albion portrait (avatar-06..11) -> float naturally at 1:1
  if (preRinged) {
    return (
      <div
        style={style}
        className={`relative inline-flex shrink-0 items-center justify-center bg-transparent drop-shadow-[0_6px_14px_rgba(0,0,0,0.65)] ${className}`}
      >
        <img
          src={resolved}
          alt={alt ?? playerName ?? "Player"}
          draggable={false}
          className="h-full w-full scale-[1.04] object-contain object-center select-none"
        />
      </div>
    );
  }

  // Case 3: Frameless plain circular Albion portrait (avatar-01..05, 12..18) or custom upload -> crisp circle, zero boxy corners
  return (
    <div
      style={style}
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#121721] ring-1 ring-white/[0.14] drop-shadow-[0_6px_14px_rgba(0,0,0,0.58)] ${className}`}
    >
      <img
        src={resolved}
        alt={alt ?? playerName ?? "Player"}
        draggable={false}
        className={
          plainCircle
            ? "h-full w-full scale-[2.0] object-contain object-center select-none"
            : "h-full w-full object-cover object-center select-none"
        }
      />
    </div>
  );
}
