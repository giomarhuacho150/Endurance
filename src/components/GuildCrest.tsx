import { useId } from "react";

export type HeraldicPattern = "chevron" | "diagonal" | "split" | "quarter";

export interface HeraldicPaletteEntry {
  id: number;
  primary: string;
  secondary: string;
  accent: string;
  barFrom: string;
  barTo: string;
}

export interface GuildCrestSpec {
  palette: HeraldicPaletteEntry;
  pattern: HeraldicPattern;
  monogram: string;
  compactMonogram: string;
}

const HERALDIC_PALETTE: readonly HeraldicPaletteEntry[] = [
  {
    id: 0,
    primary: "#C44752",
    secondary: "#822732",
    accent: "#E8828B",
    barFrom: "#872A35",
    barTo: "#DC5A65",
  },
  {
    id: 1,
    primary: "#3E72C4",
    secondary: "#244782",
    accent: "#7AA8EE",
    barFrom: "#284E8F",
    barTo: "#518AE2",
  },
  {
    id: 2,
    primary: "#38946B",
    secondary: "#1E5C40",
    accent: "#6BC99E",
    barFrom: "#236A4A",
    barTo: "#48B382",
  },
  {
    id: 3,
    primary: "#C49238",
    secondary: "#805A1B",
    accent: "#E6C172",
    barFrom: "#89611F",
    barTo: "#DDA94A",
  },
  {
    id: 4,
    primary: "#885EC4",
    secondary: "#543485",
    accent: "#B894ED",
    barFrom: "#5D3B92",
    barTo: "#A175DF",
  },
  {
    id: 5,
    primary: "#338E9E",
    secondary: "#1C5863",
    accent: "#6CC3D2",
    barFrom: "#216572",
    barTo: "#44ABBD",
  },
  {
    id: 6,
    primary: "#C4683E",
    secondary: "#803E1F",
    accent: "#E89973",
    barFrom: "#8B4423",
    barTo: "#DF7C4F",
  },
  {
    id: 7,
    primary: "#5466C9",
    secondary: "#313F8B",
    accent: "#8D9CEF",
    barFrom: "#38479A",
    barTo: "#6A7DE2",
  },
  {
    id: 8,
    primary: "#BF4D77",
    secondary: "#7B2A49",
    accent: "#E585A8",
    barFrom: "#862F50",
    barTo: "#DA618E",
  },
  {
    id: 9,
    primary: "#6E9642",
    secondary: "#436023",
    accent: "#A1C774",
    barFrom: "#4B6B27",
    barTo: "#84B252",
  },
  {
    id: 10,
    primary: "#4688B8",
    secondary: "#285678",
    accent: "#7EB9E4",
    barFrom: "#2D6085",
    barTo: "#59A0D3",
  },
  {
    id: 11,
    primary: "#B87B44",
    secondary: "#784B22",
    accent: "#E0A875",
    barFrom: "#825226",
    barTo: "#D29156",
  },
  {
    id: 12,
    primary: "#A3528F",
    secondary: "#672D59",
    accent: "#D186BF",
    barFrom: "#723363",
    barTo: "#BE66A8",
  },
  {
    id: 13,
    primary: "#3A9B86",
    secondary: "#206052",
    accent: "#71CEBA",
    barFrom: "#256E5E",
    barTo: "#4BB8A0",
  },
  {
    id: 14,
    primary: "#CA5742",
    secondary: "#853122",
    accent: "#EC8A78",
    barFrom: "#913726",
    barTo: "#E26D57",
  },
  {
    id: 15,
    primary: "#AD933B",
    secondary: "#6F5B1E",
    accent: "#D6BF6B",
    barFrom: "#7B6522",
    barTo: "#C7AB4B",
  },
] as const;

const HERALDIC_PATTERNS: readonly HeraldicPattern[] = [
  "chevron",
  "diagonal",
  "split",
  "quarter",
];

function fnv1aHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function cleanEntityBaseName(raw: string): string {
  return raw
    .trim()
    .replace(/^\[[^\]]+\]\s*/, "")
    .replace(/\s+\+\d+$/, "")
    .trim();
}

function normalizeSeed(name: string, allianceTag?: string | null): string {
  const cleanName = cleanEntityBaseName(name).toLowerCase();
  if (cleanName) return cleanName;
  return (allianceTag ?? "").trim().toLowerCase() || "albion";
}

function buildGuildMonogram(
  rawName: string,
  allianceTag?: string | null,
): { full: string; compact: string } {
  const base = cleanEntityBaseName(rawName) || (allianceTag ?? "").trim();
  if (!base) {
    return { full: "GL", compact: "GL" };
  }

  // Split words and also detect camelCase boundaries for crisp initials
  const expanded = base.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
  const rawTokens = expanded
    .split(/[\s._\-/]+/)
    .map((tok) => tok.replace(/[^a-zA-Z0-9\u00C0-\u024F]/g, ""))
    .filter(Boolean);

  if (rawTokens.length === 0) {
    const fallback = base.slice(0, 2).toUpperCase();
    return { full: fallback, compact: fallback };
  }

  if (rawTokens.length === 1) {
    const token = rawTokens[0].toUpperCase();
    const full = token.length <= 3 ? token : token.slice(0, 3);
    const compact = token.slice(0, 2);
    return { full, compact };
  }

  const fillerWords = new Set([
    "OF",
    "THE",
    "DE",
    "DEL",
    "LA",
    "LAS",
    "LOS",
    "EL",
    "Y",
    "AND",
  ]);
  const meaningful = rawTokens.filter(
    (tok) => !fillerWords.has(tok.toUpperCase()),
  );
  const pool = meaningful.length >= 2 ? meaningful : rawTokens;

  const full = pool
    .slice(0, 3)
    .map((tok) => tok[0].toUpperCase())
    .join("");
  const compact = pool
    .slice(0, 2)
    .map((tok) => tok[0].toUpperCase())
    .join("");

  return { full, compact };
}

export function getGuildCrestSpec(
  name: string,
  allianceTag?: string | null,
): GuildCrestSpec {
  const seed = normalizeSeed(name, allianceTag);
  const hash = fnv1aHash(seed);
  const paletteIndex = hash % HERALDIC_PALETTE.length;
  const patternIndex = (hash >>> 8) % HERALDIC_PATTERNS.length;
  const mono = buildGuildMonogram(name, allianceTag);

  return {
    palette: HERALDIC_PALETTE[paletteIndex],
    pattern: HERALDIC_PATTERNS[patternIndex],
    monogram: mono.full,
    compactMonogram: mono.compact,
  };
}

/**
 * Resolves deterministic crests for two opposing factions in a battle while
 * guaranteeing the right faction shifts to a complementary heraldic hue if both
 * names happen to hash to the same palette slot.
 */
export function resolveClashCrestPair(
  leftName: string,
  leftAlliance: string | null | undefined,
  rightName: string,
  rightAlliance: string | null | undefined,
): { left: GuildCrestSpec; right: GuildCrestSpec; rightColorShifted: boolean } {
  const left = getGuildCrestSpec(leftName, leftAlliance);
  const baseRight = getGuildCrestSpec(rightName, rightAlliance);

  if (left.palette.id !== baseRight.palette.id) {
    return { left, right: baseRight, rightColorShifted: false };
  }

  const shiftedIndex = (baseRight.palette.id + 7) % HERALDIC_PALETTE.length;
  return {
    left,
    right: {
      ...baseRight,
      palette: HERALDIC_PALETTE[shiftedIndex],
    },
    rightColorShifted: true,
  };
}

interface GuildCrestProps {
  name: string;
  allianceTag?: string | null;
  size?: number;
  paletteOverride?: HeraldicPaletteEntry;
  className?: string;
}

const SHIELD_PATH =
  "M 4 5.5 Q 20 2 36 5.5 L 36 22 C 36 32.5 27.5 39 20 42 C 12.5 39 4 32.5 4 22 Z";

export function GuildCrest({
  name,
  allianceTag,
  size = 44,
  paletteOverride,
  className = "",
}: GuildCrestProps) {
  const uid = useId().replace(/:/g, "");
  const spec = getGuildCrestSpec(name, allianceTag);
  const palette = paletteOverride ?? spec.palette;
  const isCompact = size <= 26;
  const label = isCompact ? spec.compactMonogram : spec.monogram;
  const fontSize = isCompact ? 14 : label.length >= 3 ? 11.5 : 13.5;

  const clipId = `crest-clip-${uid}`;
  const sheenId = `crest-sheen-${uid}`;

  return (
    <svg
      width={size}
      height={Math.round(size * 1.08)}
      viewBox="0 0 40 44"
      fill="none"
      role="img"
      aria-label={cleanEntityBaseName(name) || allianceTag || "Guild crest"}
      className={`shrink-0 select-none ${className}`}
    >
      <defs>
        <clipPath id={clipId}>
          <path d={SHIELD_PATH} />
        </clipPath>
        <linearGradient id={sheenId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.24" />
          <stop offset="46%" stopColor="#FFFFFF" stopOpacity="0.02" />
          <stop offset="100%" stopColor="#09090B" stopOpacity="0.34" />
        </linearGradient>
      </defs>

      {/* Base shield body + deterministic heraldic division */}
      <g clipPath={`url(#${clipId})`}>
        <rect x="0" y="0" width="40" height="44" fill={palette.primary} />

        {spec.pattern === "chevron" && (
          <>
            <path d="M 0 21 L 20 11 L 40 21 L 40 44 L 0 44 Z" fill={palette.secondary} />
            <path
              d="M 0 21 L 20 11 L 40 21"
              stroke={palette.accent}
              strokeOpacity="0.45"
              strokeWidth="1.4"
              fill="none"
            />
          </>
        )}

        {spec.pattern === "diagonal" && (
          <>
            <polygon points="0,34 40,8 40,44 0,44" fill={palette.secondary} />
            <line
              x1="0"
              y1="34"
              x2="40"
              y2="8"
              stroke={palette.accent}
              strokeOpacity="0.45"
              strokeWidth="1.4"
            />
          </>
        )}

        {spec.pattern === "split" && (
          <>
            <rect x="20" y="0" width="20" height="44" fill={palette.secondary} />
            <line
              x1="20"
              y1="0"
              x2="20"
              y2="44"
              stroke={palette.accent}
              strokeOpacity="0.38"
              strokeWidth="1.2"
            />
          </>
        )}

        {spec.pattern === "quarter" && (
          <>
            <rect x="20" y="0" width="20" height="22" fill={palette.secondary} />
            <rect x="0" y="22" width="20" height="22" fill={palette.secondary} />
            <line
              x1="20"
              y1="0"
              x2="20"
              y2="44"
              stroke={palette.accent}
              strokeOpacity="0.3"
              strokeWidth="1"
            />
            <line
              x1="0"
              y1="22"
              x2="40"
              y2="22"
              stroke={palette.accent}
              strokeOpacity="0.3"
              strokeWidth="1"
            />
          </>
        )}

        {/* Subtle metallic top sheen */}
        <rect x="0" y="0" width="40" height="44" fill={`url(#${sheenId})`} />
      </g>

      {/* Outer dark bevel + inner heraldic rim */}
      <path
        d={SHIELD_PATH}
        stroke="rgba(9, 9, 11, 0.72)"
        strokeWidth="2.1"
        strokeLinejoin="round"
      />
      <path
        d={SHIELD_PATH}
        stroke={palette.accent}
        strokeOpacity="0.52"
        strokeWidth="1"
        strokeLinejoin="round"
      />

      {/* Crisp centered monogram */}
      <text
        x="20"
        y="24.5"
        textAnchor="middle"
        dominantBaseline="central"
        fill="#FAFAFA"
        stroke="rgba(9, 9, 11, 0.58)"
        strokeWidth={isCompact ? 2.6 : 2.3}
        paintOrder="stroke"
        fontFamily="Inter, -apple-system, BlinkMacSystemFont, sans-serif"
        fontWeight="700"
        fontSize={fontSize}
        letterSpacing={label.length >= 3 ? "-0.04em" : "-0.02em"}
      >
        {label}
      </text>
    </svg>
  );
}
