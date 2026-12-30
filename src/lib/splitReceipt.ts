import {
  clampFrame,
  normalizeBannerUrl,
  type ReceiptBackgroundPref,
} from "./bannerCatalog.ts";
import { activityLabel, formatSilver, serverLabel } from "./i18n.ts";
import type {
  ActivityProfile,
  AlbionServer,
  Language,
  PingSplitRecord,
  RepairsOrder,
  SavePingSplitPayload,
  SplitParticipantRole,
} from "../types/pandora";

export type { SplitParticipantRole } from "../types/pandora";
export type PenaltyKind = "none" | "percent" | "fixed";
export type FineDestinationMode = "redistribute" | "guild_bank";

export interface SplitParticipantInputRow {
  id: string;
  name: string;
  role: SplitParticipantRole;
  penaltyKind: PenaltyKind;
  penaltyValue: number;
  penaltyReason: string;
}

export interface SplitParticipantPayout {
  name: string;
  role: SplitParticipantRole;
  basePayout: number;
  penaltySilver: number;
  penaltyKind: PenaltyKind;
  penaltyValue: number;
  penaltyReason: string;
  roleBonusSilver?: number;
  unpaidDebt?: number;
  bonusSilver: number;
  finalPayout: number;
  isSummaryGroup?: boolean;
  groupCount?: number;
}

export interface ReceiptMissingPlayer {
  playerName: string;
  missingCount: number;
  missingSilver: number;
}

export interface SplitReceiptData {
  guildName?: string;
  remainder?: number;
  roundingDistributed?: number;
  folioId?: string;
  server?: AlbionServer;
  title: string;
  activity: ActivityProfile;
  utcStamp: string;
  totalDeductions?: number;
  guildTax?: number;
  uncoveredExpenses?: number;
  repairsOrder?: "before_tax" | "after_tax";
  scoutPct?: number;
  gross: number;
  repair: number;
  netAfterRepair: number;
  players: number;
  partyCap: number | null;
  callerPct: number;
  callerSilver: number;
  activeScouts: number;
  scoutsTotalSilver: number;
  perScoutSilver: number;
  distributable: number;
  perPerson: number;
  missingPlayers: ReceiptMissingPlayer[];
  fineDestination?: FineDestinationMode;
  totalPenaltiesSilver?: number;
  penaltiesToGuildBank?: number;
  penaltiesRedistributed?: number;
  participants?: SplitParticipantPayout[];
  background?: ReceiptBackgroundPref | null;
}

interface ExtendedSplitMetadataV2 {
  version: 2;
  guildName?: string;
  remainder?: number;
  roundingDistributed?: number;
  totalDeductions?: number;
  guildTax?: number;
  uncoveredExpenses?: number;
  repairsOrder?: RepairsOrder;
  scoutPct?: number;
  folioId?: string;
  server?: AlbionServer;
  missingPlayers: ReceiptMissingPlayer[];
  fineDestination?: FineDestinationMode;
  totalPenaltiesSilver?: number;
  penaltiesToGuildBank?: number;
  penaltiesRedistributed?: number;
  participants?: SplitParticipantPayout[];
  background?: ReceiptBackgroundPref | null;
}

function silver(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function readMissingPlayers(raw: unknown): ReceiptMissingPlayer[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 200).flatMap(item =>
    typeof item?.playerName === "string" && item.playerName.trim() && silver(item.missingCount)
      ? [{ playerName: item.playerName.trim(), missingCount: item.missingCount, missingSilver: silver(item.missingSilver) }]
      : []);
}

function readPayouts(raw: unknown): SplitParticipantPayout[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 200).flatMap(row => {
    if (typeof row?.name !== "string" || !row.name.trim() ||
        !Number.isSafeInteger(row.finalPayout) || row.finalPayout < 0) return [];
    return [{
      name: row.name.trim(),
      role: ["caller", "scout", "excluded"].includes(row.role) ? row.role : "member",
      basePayout: silver(row.basePayout),
      roleBonusSilver: silver(row.roleBonusSilver),
      penaltySilver: silver(row.penaltySilver),
      unpaidDebt: silver(row.unpaidDebt),
      penaltyKind: ["fixed", "percent"].includes(row.penaltyKind) ? row.penaltyKind : "none",
      penaltyValue: Number.isFinite(row.penaltyValue) ? Math.max(0, row.penaltyValue) : 0,
      penaltyReason: typeof row.penaltyReason === "string" ? row.penaltyReason : "",
      bonusSilver: silver(row.bonusSilver),
      finalPayout: row.finalPayout,
    }];
  });
}

function parseExtendedSplitMeta(raw: string): ExtendedSplitMetadataV2 | null {
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.version === 2) {
      const missingPlayers = readMissingPlayers(parsed.missingPlayers);
      const participants = readPayouts(parsed.participants);
      const rawBg = parsed.background as
        | Partial<ReceiptBackgroundPref>
        | null
        | undefined;
      const background: ReceiptBackgroundPref | undefined =
        rawBg && typeof rawBg === "object"
          ? (() => {
              const normalized = normalizeBannerUrl(rawBg.bannerUrl);
              const hasCustomBanner =
                typeof rawBg.hasCustomBanner === "boolean"
                  ? rawBg.hasCustomBanner && Boolean(normalized)
                  : Boolean(normalized);
              return {
                bannerUrl: hasCustomBanner ? normalized : null,
                frame: clampFrame(rawBg.frame),
                hasCustomBanner,
              };
            })()
          : undefined;
      return {
        version: 2,
        guildName:
          typeof parsed.guildName === "string" ? parsed.guildName : undefined,
        remainder: parsed.remainder == null ? undefined : silver(parsed.remainder),
        roundingDistributed: parsed.roundingDistributed == null ? undefined : silver(parsed.roundingDistributed),
        scoutPct: Number.isFinite(parsed.scoutPct) ? Math.min(100, Math.max(0, parsed.scoutPct)) : undefined,
        repairsOrder: parsed.repairsOrder === "after_tax" ? "after_tax" : "before_tax",
        uncoveredExpenses: parsed.uncoveredExpenses == null ? undefined : silver(parsed.uncoveredExpenses),
        guildTax: parsed.guildTax == null ? undefined : silver(parsed.guildTax),
        totalDeductions: parsed.totalDeductions == null ? undefined : silver(parsed.totalDeductions),
        folioId:
          typeof parsed.folioId === "string" ? parsed.folioId : undefined,
        server: ["americas", "europe", "asia"].includes(parsed.server) ? parsed.server : undefined,
        missingPlayers,
        fineDestination:
          parsed.fineDestination === "guild_bank"
            ? "guild_bank"
            : "redistribute",
        totalPenaltiesSilver: silver(parsed.totalPenaltiesSilver),
        penaltiesToGuildBank: silver(parsed.penaltiesToGuildBank),
        penaltiesRedistributed: silver(parsed.penaltiesRedistributed),
        participants,
        background,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function parseMissingPlayersJson(raw: string): ReceiptMissingPlayer[] {
  const v2 = parseExtendedSplitMeta(raw);
  if (v2) return v2.missingPlayers;
  try {
    return readMissingPlayers(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function pingRecordToCardData(
  record: PingSplitRecord,
): SplitReceiptData {
  const v2 = parseExtendedSplitMeta(record.missing_players_json);
  return {
    folioId: v2?.folioId || generateFolioId(record.id),
    server: v2?.server,
    guildName: v2?.guildName,
    remainder: v2?.remainder,
    roundingDistributed: v2?.roundingDistributed,
    title: record.title,
    activity: Object.hasOwnProperty.call(activityBanners, record.activity_type) ? record.activity_type : "world_boss",
    utcStamp: record.utc_stamp,
    totalDeductions: v2?.totalDeductions,
    guildTax: v2?.guildTax,
    uncoveredExpenses: v2?.uncoveredExpenses,
    repairsOrder: v2?.repairsOrder,
    scoutPct: v2?.scoutPct,
    gross: silver(record.gross_silver),
    repair: silver(record.bank_repair_silver),
    netAfterRepair: silver(record.net_chest_silver),
    players: Math.min(200, silver(record.participants_count)),
    partyCap: record.party_cap,
    callerPct: record.caller_pct,
    callerSilver: silver(record.caller_silver),
    activeScouts: silver(record.scout_count),
    scoutsTotalSilver: silver(record.scouts_total_silver),
    perScoutSilver: silver(record.per_scout_silver),
    distributable: silver(record.distributable_silver),
    perPerson: silver(record.per_person_silver),
    missingPlayers: v2
      ? v2.missingPlayers
      : parseMissingPlayersJson(record.missing_players_json),
    fineDestination: v2?.fineDestination,
    totalPenaltiesSilver: v2?.totalPenaltiesSilver,
    penaltiesToGuildBank: v2?.penaltiesToGuildBank,
    penaltiesRedistributed: v2?.penaltiesRedistributed,
    participants: v2?.participants,
    background: v2?.background,
  };
}

// Keep the receipt ID, original timestamps, Discord copy and payout metadata.
// The first history format stored only the list of missing players.
export function withReceiptBackground(
  record: PingSplitRecord,
  background: ReceiptBackgroundPref,
): PingSplitRecord | null {
  // An unreadable or future format must never be overwritten by the editor.
  let raw;
  try {
    raw = JSON.parse(record.missing_players_json || "[]");
  } catch {
    return null;
  }
  const meta = Array.isArray(raw) ? { version: 2, missingPlayers: raw } : raw;
  if (meta?.version !== 2) return null;
  return {
    ...record,
    missing_players_json: JSON.stringify({ ...meta, background }),
  };
}

export function buildSavePayload(
  recordId: string,
  summary: SplitReceiptData,
  discordMarkdown: string,
): SavePingSplitPayload {
  const metadataEnvelope: ExtendedSplitMetadataV2 = {
    version: 2,
    guildTax: summary.guildTax,
    uncoveredExpenses: summary.uncoveredExpenses,
    repairsOrder: summary.repairsOrder,
    scoutPct: summary.scoutPct,
    totalDeductions: summary.totalDeductions,
    folioId: summary.folioId,
    guildName: summary.guildName,
    remainder: summary.remainder,
    roundingDistributed: summary.roundingDistributed,
    server: summary.server,
    missingPlayers: summary.missingPlayers,
    fineDestination: summary.fineDestination,
    totalPenaltiesSilver: summary.totalPenaltiesSilver,
    penaltiesToGuildBank: summary.penaltiesToGuildBank,
    penaltiesRedistributed: summary.penaltiesRedistributed,
    participants: summary.participants,
    background: summary.background ?? undefined,
  };

  return {
    id: recordId,
    title: summary.title,
    activity_type: summary.activity,
    utc_stamp: summary.utcStamp,
    gross_silver: summary.gross,
    bank_repair_silver: summary.repair,
    net_chest_silver: summary.netAfterRepair,
    participants_count: summary.players,
    party_cap: summary.partyCap,
    caller_pct: summary.callerPct,
    caller_silver: summary.callerSilver,
    scout_count: summary.activeScouts,
    scouts_total_silver: summary.scoutsTotalSilver,
    per_scout_silver: summary.perScoutSilver,
    distributable_silver: summary.distributable,
    per_person_silver: summary.perPerson,
    missing_players_json: JSON.stringify(metadataEnvelope),
    discord_markdown: discordMarkdown,
  };
}

export function generateFolioId(seed?: string): string {
  if (seed) {
    let hash = 2166136261;
    for (let i = 0; i < seed.length; i += 1) {
      hash ^= seed.charCodeAt(i);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    const num = String((hash % 9000) + 1000);
    return `#PND-${num}`;
  }
  const now = new Date();
  const hh = String(now.getUTCHours()).padStart(2, "0");
  const mm = String(now.getUTCMinutes()).padStart(2, "0");
  return `#PND-${hh}${mm}`;
}

export function participantRoleLabel(
  role: SplitParticipantRole,
  language: Language,
): string {
  switch (role) {
    case "excluded":
      return language === "es" ? "Excluido" : "Excluded";
    case "caller":
      return "Caller";
    case "scout":
      return "Scout";
    default:
      return "Normal";
  }
}

// The role pools and redistributed fines are already included in player payouts.
export function roundingNote(language: Language) {
  return language === "es"
    ? "El resto se asigna a las fracciones mayores. En caso de empate, se sigue el orden de la lista."
    : "Larger fractional shares receive the remainder first. Roster order settles ties.";
}

export function receiptBreakdown(data: SplitReceiptData, language: Language) {
  const es = language === "es";
  const costs = [
    { label: es ? "Reparaciones" : "Repairs", amount: -data.repair },
    {
      label: es ? "Impuesto del gremio" : "Guild tax",
      amount: -(data.guildTax ?? 0),
    },
  ];
  if (data.repairsOrder === "after_tax") costs.reverse();
  const ledger = [
    { label: es ? "Total del cofre" : "Gross chest", amount: data.gross },
    ...costs,
    {
      label: es ? "Multas al gremio" : "Fines to guild",
      amount: -(data.penaltiesToGuildBank ?? 0),
    },
  ];
  const redistributed = {
    label: es ? "Multas redistribuidas" : "Redistributed fines",
    amount: data.penaltiesRedistributed ?? 0,
  };
  const bonuses = [
    { label: es ? "Para Caller" : "Caller bonus", amount: data.callerSilver },
    {
      label: es ? "Para Scouts" : "Scout bonus",
      amount: data.scoutsTotalSilver,
    },
    redistributed,
  ];
  const total = {
    label: es ? "Total de pagos" : "Total payouts",
    amount: data.distributable,
  };
  const remainder = data.roundingDistributed && !data.remainder
    ? { label: es ? "Resto ya asignado" : "Remainder allocated", amount: data.roundingDistributed }
    : { label: es ? "Sin repartir" : "Unallocated", amount: data.remainder ?? 0 };
  const deficit = {
    label: es ? "Reparaciones sin cubrir" : "Uncovered repairs",
    amount: data.uncoveredExpenses ?? 0,
  };
  return { ledger, bonuses, redistributed, total, remainder, deficit };
}

function adjustmentLines(
  p: SplitParticipantPayout,
  language: Language,
) {
  const parts: string[] = [];
  if (p.roleBonusSilver && (p.role !== "scout" || p.basePayout > 0))
    parts.push("+" + formatSilver(p.roleBonusSilver, language));
  const fine = language === "es" ? "multa" : "fine";
  const fineAmount = p.penaltySilver + (p.unpaidDebt ?? 0);
  if (fineAmount) {
    parts.push(
      "-" +
        formatSilver(fineAmount, language) +
        (p.penaltyKind === "percent" ? ` (${fine} ${p.penaltyValue}%)` : ` (${fine})`),
    );
    if (p.penaltyReason) parts.push(p.penaltyReason);
  }
  if (p.bonusSilver)
    parts.push("+" + formatSilver(p.bonusSilver, language) + ` (${fine})`);
  return parts.length ? parts : ["—"];
}

export function formatParticipantAdjustment(
  p: SplitParticipantPayout,
  language: Language,
): string {
  return adjustmentLines(p, language).join(" · ");
}

export function formatReceiptDiscordText(
  data: SplitReceiptData,
  language: Language,
) {
  const es = language === "es";
  const money = (n: number) => formatSilver(n, language);
  const title = data.title || activityLabel(data.activity, language);
  const { ledger, bonuses, redistributed, total, remainder, deficit } =
    receiptBreakdown(data, language);
  const lines = [
    `**Pandora · ${title} · ${data.folioId ?? generateFolioId(title)}**`,
    [
      data.guildName,
      data.server && serverLabel(data.server, language),
      data.utcStamp,
    ]
      .filter(Boolean)
      .join(" · "),
    `**${es ? "Pago base por persona" : "Base pay per player"} · ${money(data.perPerson)} ${es ? "plata" : "silver"}**`,
    "```text",
    ...[
      ...ledger,
      total,
      ...bonuses,
      ...(data.remainder === undefined ? [] : [remainder]),
      ...(deficit.amount ? [deficit] : []),
    ].filter(line => line === total || line.amount !== 0).map((line) => {
      const sign = line === redistributed && line.amount > 0 ? "+" : "";
      return line.label.padEnd(27) + (sign + money(line.amount)).padStart(17);
    }),
    ...(data.roundingDistributed ? [roundingNote(language)] : []),
    "",
    es
      ? "Jugador · Rol · Pago final · Ajustes"
      : "Player · Role · Final payout · Adjustments",
  ];
  for (const p of data.participants ?? []) {
    const adjustment = formatParticipantAdjustment(p, language);
    lines.push(
      [
        p.name,
        p.role !== "member" ? participantRoleLabel(p.role, language) : null,
        money(p.finalPayout),
        adjustment === "—" ? null : adjustment,
      ]
        .filter(Boolean)
        .join(" · "),
    );
  }
  if (data.missingPlayers.length) lines.push(pendingReturns(data, language));
  lines.push("```");
  return lines.join("\n");
}

export function pendingReturns(data: SplitReceiptData, language: Language) {
  return (
    (language === "es" ? "Por devolver · " : "Pending returns · ") +
    data.missingPlayers
      .map((m) => `${m.playerName} (×${m.missingCount})`)
      .join(", ")
  );
}

export const activityBanners: Record<ActivityProfile, string> = {
  world_boss: "/assets/banners/banner-40.jpg",
  avalonian: "/assets/banners/banner-19.jpg",
  ganking: "/assets/banners/banner-16.jpg",
  tracking: "/assets/banners/banner-01.jpg",
  static_dungeon: "/assets/banners/banner-17.jpg",
  zvz: "/assets/banners/banner-05.jpg",
};

export interface ReceiptLayoutGeometry {
  width: number;
  height: number;
  columns: number;
  rows: number;
  rowHeight: number;
  bodyY: number;
  edge: number;
  gap: number;
  columnWidth: number;
}

// Mirrors src-tauri/src/economy/receipt/layout.rs pixel-for-pixel so preview
// aspect ratio, click-to-copy hit zones and banner editor drag bounds stay locked.
export function computeReceiptLayout(
  playerCount: number,
  summaryCount: number,
  hasPending: boolean,
): ReceiptLayoutGeometry {
  const width = 1000;
  const edge = 52;
  const gap = 44;
  const ledgerY = 276;
  const count = Math.max(0, Math.min(200, Math.trunc(playerCount)));
  const columns = count <= 24 ? 1 : 2;
  const rows = Math.ceil(count / columns);
  const columnWidth = Math.floor((width - 2 * edge - (columns - 1) * gap) / columns);
  const summaryRows = Math.ceil(Math.max(0, summaryCount) / 2);
  const cardH = summaryRows === 0 ? 66 : 98 + summaryRows * 38;
  const bodyY = ledgerY + cardH + 78;
  let rowHeight: number;
  if (columns === 1) {
    rowHeight = count <= 4 ? 76 : count <= 8 ? 72 : count <= 16 ? 64 : 58;
  } else {
    rowHeight = rows <= 30 ? 52 : rows <= 65 ? 48 : 44;
  }
  const height =
    rows === 0
      ? ledgerY + cardH + (hasPending ? 88 : 44)
      : bodyY + rows * rowHeight + (hasPending ? 84 : 46);
  return {
    width,
    height,
    columns,
    rows,
    rowHeight,
    bodyY,
    edge,
    gap,
    columnWidth,
  };
}

export function computeReceiptLayoutFromData(
  data: SplitReceiptData,
  language: Language,
): ReceiptLayoutGeometry {
  const spec = receiptSpec(data, language);
  const nonZeroSummary = spec.summary.filter((entry) => entry.amount !== 0).length;
  return computeReceiptLayout(
    spec.payouts.length,
    nonZeroSummary,
    spec.pending.length > 0,
  );
}

// Only display data crosses IPC. Layout, glyph selection and rasterization
// live in one place in Rust. Keep exact adjustments in Discord and tooltips.
export function receiptSpec(data: SplitReceiptData, language: Language) {
  const es = language === "es";
  const title = data.title.trim() || activityLabel(data.activity, language);
  const { remainder } = receiptBreakdown(data, language);
  const costs = [
    { label: es ? "Reparaciones" : "Repairs", amount: -data.repair },
    { label: es ? "Impuesto" : "Guild tax", amount: -(data.guildTax ?? 0) },
  ];
  if (data.repairsOrder === "after_tax") costs.reverse();
  const adjustments = [
    ...costs,
    { label: "Caller", amount: data.callerSilver },
    { label: "Scouts", amount: data.scoutsTotalSilver },
    { label: es ? "Multas" : "Fines", amount: -(data.penaltiesToGuildBank ?? 0) },
    { label: es ? "Redistribuido" : "Redistributed", amount: data.penaltiesRedistributed ?? 0 },
    { label: data.remainder ? (es ? "Resto" : "Remainder") : (es ? "Asignado" : "Allocated"),
      amount: remainder.amount },
    { label: es ? "Sin cubrir" : "Uncovered", amount: data.uncoveredExpenses ?? 0 },
  ].filter(({ amount }) => Number.isSafeInteger(amount) && amount !== 0);
  const summary =
    adjustments.length > 0 || data.gross !== data.distributable
      ? [
          ...(Number.isSafeInteger(data.gross) && data.gross !== 0
            ? [{ label: es ? "Cofre" : "Chest", amount: data.gross }]
            : []),
          ...adjustments,
        ]
      : [];

  const guild = data.guildName?.trim();
  const region = data.server ? serverLabel(data.server, language) : "";
  return {
    language,
    context: [guild || "Pandora", region].filter(Boolean).join(" · "),
    title,
    stamp: data.utcStamp,
    folio: data.folioId || generateFolioId(title),
    base: data.perPerson,
    players: data.players,
    total: data.distributable,
    summary,
    payouts: (data.participants ?? []).map((p) => {
      const role = p.role === "member" ? "" : participantRoleLabel(p.role, language);
      const fineAmount = p.penaltySilver + (p.unpaidDebt ?? 0);
      const adjustment = fineAmount > 0
        ? "−" + formatSilver(fineAmount, language)
        : p.bonusSilver ? "+" + formatSilver(p.bonusSilver, language) : "";
      return {
        name: p.name,
        amount: Math.max(0, p.finalPayout),
        badge: [role, adjustment].filter(Boolean).join(" · "),
        attention: fineAmount > 0,
      };
    }),
    pending: data.missingPlayers.length ? pendingReturns(data, language) : "",
  };
}
