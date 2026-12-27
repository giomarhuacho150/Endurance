import { useCallback, useMemo, useState } from "react";

export type CardTint =
  | "neutral"
  | "amber"
  | "emerald"
  | "cyan"
  | "indigo"
  | "ruby"
  | "violet";

export type LayoutSectionId = "home" | "combatloot_solo" | "combatloot_party";

export interface CardTintPreset {
  id: CardTint;
  labelEs: string;
  labelEn: string;
  swatch: string;
  panelBorderClass: string;
  topGlowBackground?: string;
  headerAccentClass: string;
  barClass: string;
}

export const CARD_TINTS: readonly CardTintPreset[] = [
  {
    id: "neutral",
    labelEs: "Neutro",
    labelEn: "Neutral",
    swatch: "#a1a1aa",
    panelBorderClass: "border-white/[0.1] border-t-white/[0.18]",
    headerAccentClass: "text-zinc-300",
    barClass: "bg-zinc-400",
  },
  {
    id: "amber",
    labelEs: "Ámbar",
    labelEn: "Amber",
    swatch: "#e2b866",
    panelBorderClass: "border-amber-400/20 border-t-amber-300/65",
    topGlowBackground:
      "radial-gradient(ellipse 68% 54% at 22% 0%, rgba(226, 184, 102, 0.095), transparent 72%)",
    headerAccentClass: "text-[#E2B866]",
    barClass: "bg-[#E2B866]",
  },
  {
    id: "emerald",
    labelEs: "Esmeralda",
    labelEn: "Emerald",
    swatch: "#34d399",
    panelBorderClass: "border-emerald-400/20 border-t-emerald-300/65",
    topGlowBackground:
      "radial-gradient(ellipse 68% 54% at 22% 0%, rgba(52, 211, 153, 0.085), transparent 72%)",
    headerAccentClass: "text-emerald-300",
    barClass: "bg-emerald-400",
  },
  {
    id: "cyan",
    labelEs: "Cian",
    labelEn: "Cyan",
    swatch: "#38bdf8",
    panelBorderClass: "border-sky-400/20 border-t-sky-300/65",
    topGlowBackground:
      "radial-gradient(ellipse 68% 54% at 22% 0%, rgba(56, 189, 248, 0.085), transparent 72%)",
    headerAccentClass: "text-sky-300",
    barClass: "bg-sky-400",
  },
  {
    id: "indigo",
    labelEs: "Índigo",
    labelEn: "Indigo",
    swatch: "#818cf8",
    panelBorderClass: "border-indigo-400/22 border-t-indigo-300/65",
    topGlowBackground:
      "radial-gradient(ellipse 68% 54% at 22% 0%, rgba(129, 140, 248, 0.09), transparent 72%)",
    headerAccentClass: "text-indigo-300",
    barClass: "bg-indigo-400",
  },
  {
    id: "ruby",
    labelEs: "Rubí",
    labelEn: "Ruby",
    swatch: "#fb7185",
    panelBorderClass: "border-rose-400/22 border-t-rose-300/65",
    topGlowBackground:
      "radial-gradient(ellipse 68% 54% at 22% 0%, rgba(251, 113, 133, 0.085), transparent 72%)",
    headerAccentClass: "text-rose-300",
    barClass: "bg-rose-400",
  },
  {
    id: "violet",
    labelEs: "Violeta",
    labelEn: "Violet",
    swatch: "#c084fc",
    panelBorderClass: "border-violet-400/22 border-t-violet-300/65",
    topGlowBackground:
      "radial-gradient(ellipse 68% 54% at 22% 0%, rgba(192, 132, 252, 0.09), transparent 72%)",
    headerAccentClass: "text-violet-300",
    barClass: "bg-violet-400",
  },
];

const TINT_BY_ID: Record<CardTint, CardTintPreset> = CARD_TINTS.reduce(
  (acc, preset) => {
    acc[preset.id] = preset;
    return acc;
  },
  {} as Record<CardTint, CardTintPreset>,
);

const VALID_TINT_SET = new Set<string>(CARD_TINTS.map((t) => t.id));

export function isValidCardTint(val: unknown): val is CardTint {
  return typeof val === "string" && VALID_TINT_SET.has(val);
}

export function getCardTintPreset(tint?: CardTint): CardTintPreset {
  return (tint && TINT_BY_ID[tint]) || TINT_BY_ID.neutral;
}

export interface SectionLayoutState {
  order: string[];
  tints: Record<string, CardTint>;
}

interface PersistedLayoutPrefsV1 {
  version: 1;
  sections: Partial<Record<LayoutSectionId, SectionLayoutState>>;
}

const STORAGE_KEY = "pandora_layout_prefs_v1";
const SCHEMA_VERSION = 1 as const;

function readStorageEnvelope(): PersistedLayoutPrefsV1 {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { version: SCHEMA_VERSION, sections: {} };
    const parsed = JSON.parse(raw) as Partial<PersistedLayoutPrefsV1> | null;
    if (
      !parsed ||
      parsed.version !== SCHEMA_VERSION ||
      typeof parsed.sections !== "object" ||
      parsed.sections === null
    ) {
      return { version: SCHEMA_VERSION, sections: {} };
    }
    return {
      version: SCHEMA_VERSION,
      sections: parsed.sections,
    };
  } catch {
    return { version: SCHEMA_VERSION, sections: {} };
  }
}

function writeStorageEnvelope(envelope: PersistedLayoutPrefsV1): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(envelope));
  } catch {
    /* ignore storage quota or private-mode failures */
  }
}

export function createDefaultSectionLayout(
  defaultOrder: readonly string[],
): SectionLayoutState {
  return {
    order: [...defaultOrder],
    tints: {},
  };
}

export function sanitizeSectionLayout(
  raw: unknown,
  defaultOrder: readonly string[],
): SectionLayoutState {
  const validSet = new Set(defaultOrder);
  const candidate =
    raw && typeof raw === "object"
      ? (raw as Partial<SectionLayoutState>)
      : null;

  const order: string[] = [];
  const seen = new Set<string>();
  if (candidate && Array.isArray(candidate.order)) {
    for (const item of candidate.order) {
      if (typeof item === "string" && validSet.has(item) && !seen.has(item)) {
        seen.add(item);
        order.push(item);
      }
    }
  }
  for (const id of defaultOrder) {
    if (!seen.has(id)) {
      seen.add(id);
      order.push(id);
    }
  }

  const tints: Record<string, CardTint> = {};
  if (candidate && candidate.tints && typeof candidate.tints === "object") {
    for (const [id, tintVal] of Object.entries(candidate.tints)) {
      if (validSet.has(id) && isValidCardTint(tintVal) && tintVal !== "neutral") {
        tints[id] = tintVal;
      }
    }
  }

  return { order, tints };
}

export function loadSectionLayout(
  section: LayoutSectionId,
  defaultOrder: readonly string[],
): SectionLayoutState {
  const envelope = readStorageEnvelope();
  return sanitizeSectionLayout(envelope.sections[section], defaultOrder);
}

export function saveSectionLayout(
  section: LayoutSectionId,
  layout: SectionLayoutState,
): void {
  const envelope = readStorageEnvelope();
  envelope.sections[section] = layout;
  writeStorageEnvelope(envelope);
}

export function resetSectionLayout(
  section: LayoutSectionId,
  defaultOrder: readonly string[],
): SectionLayoutState {
  const fresh = createDefaultSectionLayout(defaultOrder);
  const envelope = readStorageEnvelope();
  delete envelope.sections[section];
  writeStorageEnvelope(envelope);
  return fresh;
}

export function moveCardByOffset(
  order: readonly string[],
  cardId: string,
  delta: -1 | 1,
): string[] {
  const idx = order.indexOf(cardId);
  if (idx < 0) return [...order];
  const nextIdx = idx + delta;
  if (nextIdx < 0 || nextIdx >= order.length) return [...order];
  const copy = [...order];
  const [moved] = copy.splice(idx, 1);
  copy.splice(nextIdx, 0, moved);
  return copy;
}

export function reorderCardsById(
  order: readonly string[],
  fromId: string,
  toId: string,
): string[] {
  if (fromId === toId) return [...order];
  const fromIdx = order.indexOf(fromId);
  const toIdx = order.indexOf(toId);
  if (fromIdx < 0 || toIdx < 0) return [...order];
  const copy = [...order];
  const [moved] = copy.splice(fromIdx, 1);
  copy.splice(toIdx, 0, moved);
  return copy;
}

export function useSectionLayout(
  section: LayoutSectionId,
  defaultOrder: readonly string[],
) {
  const [layout, setLayout] = useState<SectionLayoutState>(() =>
    loadSectionLayout(section, defaultOrder),
  );
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const updateAndSave = useCallback(
    (updater: (prev: SectionLayoutState) => SectionLayoutState) => {
      setLayout((prev) => {
        const next = sanitizeSectionLayout(updater(prev), defaultOrder);
        saveSectionLayout(section, next);
        return next;
      });
    },
    [section, defaultOrder],
  );

  const moveUp = useCallback(
    (cardId: string) => {
      updateAndSave((prev) => ({
        ...prev,
        order: moveCardByOffset(prev.order, cardId, -1),
      }));
    },
    [updateAndSave],
  );

  const moveDown = useCallback(
    (cardId: string) => {
      updateAndSave((prev) => ({
        ...prev,
        order: moveCardByOffset(prev.order, cardId, 1),
      }));
    },
    [updateAndSave],
  );

  const reorder = useCallback(
    (fromId: string, toId: string) => {
      updateAndSave((prev) => ({
        ...prev,
        order: reorderCardsById(prev.order, fromId, toId),
      }));
    },
    [updateAndSave],
  );

  const setTint = useCallback(
    (cardId: string, tint: CardTint) => {
      updateAndSave((prev) => {
        const nextTints = { ...prev.tints };
        if (tint === "neutral") {
          delete nextTints[cardId];
        } else {
          nextTints[cardId] = tint;
        }
        return { ...prev, tints: nextTints };
      });
    },
    [updateAndSave],
  );

  const getTint = useCallback(
    (cardId: string): CardTint => layout.tints[cardId] ?? "neutral",
    [layout.tints],
  );

  const reset = useCallback(() => {
    const fresh = resetSectionLayout(section, defaultOrder);
    setLayout(fresh);
    setDraggingId(null);
    setDragOverId(null);
  }, [section, defaultOrder]);

  const isCustomized = useMemo(() => {
    if (Object.keys(layout.tints).length > 0) return true;
    return layout.order.some((id, idx) => id !== defaultOrder[idx]);
  }, [layout, defaultOrder]);

  const handleDragStart = useCallback((cardId: string) => {
    setDraggingId(cardId);
    setDragOverId(null);
  }, []);

  const handleDragOver = useCallback(
    (cardId: string) => {
      if (draggingId && draggingId !== cardId) {
        setDragOverId(cardId);
      }
    },
    [draggingId],
  );

  const handleDrop = useCallback(
    (targetId: string) => {
      if (draggingId && draggingId !== targetId) {
        reorder(draggingId, targetId);
      }
      setDraggingId(null);
      setDragOverId(null);
    },
    [draggingId, reorder],
  );

  const handleDragEnd = useCallback(() => {
    setDraggingId(null);
    setDragOverId(null);
  }, []);

  return {
    order: layout.order,
    getTint,
    setTint,
    moveUp,
    moveDown,
    reorder,
    reset,
    isCustomized,
    draggingId,
    dragOverId,
    handleDragStart,
    handleDragOver,
    handleDrop,
    handleDragEnd,
  };
}
