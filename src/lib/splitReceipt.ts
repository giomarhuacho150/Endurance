import { formatClock, formatRecordedClock } from "./clock.ts";
import type { SplitCost } from "./presets.ts";
import {
  clampFrame,
  normalizeBannerUrl,
  type ReceiptBackgroundPref,
} from "./bannerCatalog.ts";
import { activityLabel, formatSilver, serverLabel, TEXT } from "./i18n.ts";
import { auditRows, itemName, reviewPlayers } from "./chestReview.ts";
import type {
  ActivityProfile,
  AuditReport,
  AlbionServer,
  Language,
  PingSplitRecord,
  RepairsOrder,
  SavePingSplitPayload,
  SplitParticipantRole,
} from "../types/endurance";

export type { SplitParticipantRole } from "../types/endurance";
export type PenaltyKind = "none" | "percent" | "fixed";
export type FineDestinationMode = "redistribute" | "guild_bank";

export interface SplitParticipantInputRow {
  id: string;
  name: string;
  role: SplitParticipantRole;
  weightBps?: number;
  penaltyKind: PenaltyKind;
  penaltyValue: number;
  penaltyReason: string;
}

export interface SplitParticipantPayout {
  name: string;
  role: SplitParticipantRole;
  weightBps?: number;
  basePayout: number;
  penaltySilver: number;
  penaltyKind: PenaltyKind;
  penaltyValue: number;
  penaltyReason: string;
  roleBonusSilver?: number;
  nontradableDeducted?: number;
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

export function pendingPlayerNames(players: ReceiptMissingPlayer[]) {
  return new Set(players.filter(p => p.missingCount > 0).map(p => p.playerName.trim().toLowerCase()));
}

export interface SplitReceiptData {
  guildName?: string;
  guildOnly?: boolean;
  zone?: string;
  remainder?: number;
  roundingDistributed?: number;
  folioId?: string;
  server?: AlbionServer;
  title: string;
  activity: ActivityProfile;
  utcStamp: string;
  totalDeductions?: number;
  guildTax?: number;
  objectives?: number;
  nontradableToGuild?: number;
  fixedCosts?: number;
  costs?: SplitCost[];
  edited?: boolean;
  guildBps?: number;
  uncoveredExpenses?: number;
  repairsOrder?: "before_tax" | "after_tax";
  scoutPct?: number;
  gross: number;
  repair: number;
  netAfterRepair: number;
  players: number;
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
  guildOnly?: boolean;
  zone?: string;
  remainder?: number;
  roundingDistributed?: number;
  totalDeductions?: number;
  guildTax?: number;
  objectives?: number;
  nontradableToGuild?: number;
  fixedCosts?: number;
  costs?: SplitCost[];
  edited?: boolean;
  guildBps?: number;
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
  return raw.flatMap(item =>
    typeof item?.playerName === "string" && item.playerName.trim() && silver(item.missingCount)
      ? [{ playerName: item.playerName.trim(), missingCount: item.missingCount, missingSilver: silver(item.missingSilver) }]
      : []);
}

function readPayouts(raw: unknown): SplitParticipantPayout[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(row => {
    if (typeof row?.name !== "string" || !row.name.trim() ||
        !Number.isSafeInteger(row.finalPayout) || row.finalPayout < 0) return [];
    return [{
      name: row.name.trim(),
      role: ["caller", "scout", "excluded"].includes(row.role) ? row.role : "member",
      basePayout: silver(row.basePayout),
      weightBps: row.weightBps == null ? undefined : silver(row.weightBps),
      roleBonusSilver: silver(row.roleBonusSilver),
      nontradableDeducted: silver(row.nontradableDeducted),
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
        guildOnly: typeof parsed.guildOnly === "boolean" ? parsed.guildOnly : undefined,
        zone: typeof parsed.zone === "string" ? parsed.zone : undefined,
        guildName:
          typeof parsed.guildName === "string" ? parsed.guildName : undefined,
        remainder: parsed.remainder == null ? undefined : silver(parsed.remainder),
        roundingDistributed: parsed.roundingDistributed == null ? undefined : silver(parsed.roundingDistributed),
        scoutPct: Number.isFinite(parsed.scoutPct) ? Math.min(100, Math.max(0, parsed.scoutPct)) : undefined,
        repairsOrder: parsed.repairsOrder === "after_tax" ? "after_tax" : "before_tax",
        fixedCosts: silver(parsed.fixedCosts),
        edited: parsed.edited === true,
        guildBps: parsed.guildBps == null ? undefined : Math.min(10000, silver(parsed.guildBps)),
        costs: Array.isArray(parsed.costs) ? parsed.costs.filter((c: SplitCost) =>
          typeof c?.label === "string" && silver(c.amount) === c.amount) : undefined,
        uncoveredExpenses: parsed.uncoveredExpenses == null ? undefined : silver(parsed.uncoveredExpenses),
        guildTax: parsed.guildTax == null ? undefined : silver(parsed.guildTax),
        objectives: silver(parsed.objectives),
        nontradableToGuild: silver(parsed.nontradableToGuild),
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
    guildOnly: v2?.guildOnly, zone: v2?.zone,
    remainder: v2?.remainder,
    roundingDistributed: v2?.roundingDistributed,
    title: record.title,
    activity: Object.hasOwnProperty.call(activityBanners, record.activity_type) ? record.activity_type : "world_boss",
    utcStamp: record.utc_stamp ? formatRecordedClock(record.utc_stamp) : record.utc_stamp,
    totalDeductions: v2?.totalDeductions,
    guildTax: v2?.guildTax,
    fixedCosts: v2?.fixedCosts,
    edited: v2?.edited,
    costs: v2?.costs,
    guildBps: v2?.guildBps,
    uncoveredExpenses: v2?.uncoveredExpenses,
    repairsOrder: v2?.repairsOrder,
    scoutPct: v2?.scoutPct,
    gross: silver(record.gross_silver),
    repair: silver(record.bank_repair_silver),
    netAfterRepair: silver(record.net_chest_silver),
    players: silver(record.participants_count),
    objectives: v2?.objectives,
    nontradableToGuild: v2?.nontradableToGuild,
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
    guildOnly: summary.guildOnly, zone: summary.zone,
    objectives: summary.objectives,
    nontradableToGuild: summary.nontradableToGuild,
    fixedCosts: summary.fixedCosts,
    edited: summary.edited,
    costs: summary.costs,
    guildBps: summary.guildBps,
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
    party_cap: null,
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
    return `#END-${num}`;
  }
  const now = new Date();
  return "#END-" + formatClock(now, { utc: true }).replace(":", "");
}

export function participantRoleLabel(
  role: SplitParticipantRole,
  language: Language,
): string {
  switch (role) {
    case "excluded":
      return TEXT[language].presetExcluded;
    case "caller":
      return TEXT[language].presetCaller;
    case "scout":
      return TEXT[language].scoutRole;
    default:
      return TEXT[language].presetMember;
  }
}

// The role pools and redistributed fines are already included in player payouts.
export function roundingNote(language: Language) {
  return language === "es"
    ? "El resto se asigna a las fracciones mayores. En caso de empate, se sigue el orden de la lista."
    : "Larger fractional shares receive the remainder first. Roster order settles ties.";
}

function allocationLabel(data: SplitReceiptData, language: Language, fallback: string) {
  const t = TEXT[language];
  if ((data.activity === "castles" || data.activity === "zvz") && data.guildTax &&
      data.guildTax === Math.max(0, data.gross - (data.fixedCosts ?? 0)) - data.repair) return t.presetBank;
  return data.activity === "world_boss" || data.activity === "zvz" ? t.presetReserve : fallback;
}

function grossLabel(data: SplitReceiptData, language: Language) {
  if (data.edited) return language === "es" ? "Bruto (venta real)" : "Gross (actual sale)";
  return language === "es" ? "Total del cofre" : "Gross chest";
}

function guildLabel(data: SplitReceiptData, language: Language, fallback: string) {
  if (data.guildBps == null) return allocationLabel(data, language, fallback);
  return (language === "es" ? "Gremio " : "Guild ") + data.guildBps / 100 + "%";
}

function weightLabel(p: SplitParticipantPayout) {
  return p.role !== "excluded" && p.weightBps != null && p.weightBps !== 10000 ? p.weightBps / 100 + "%" : "";
}

function fixedCostLines(data: SplitReceiptData, language: Language) {
  const costs = data.fixedCosts ?? 0;
  if (costs <= 0) return [];
  const es = language === "es";
  const details = data.costs?.filter(c => c.amount > 0) ?? [];
  const label = es ? "Gastos fijos" : "Fixed costs";
  const lines = details.reduce((sum, c) => sum + c.amount, 0) === costs
    ? details.map(c => ({ label: label + " · " + (c.label.trim() || "—"), amount: -c.amount }))
    : [{ label, amount: -costs }];
  return [
    ...lines,
    { label: es ? "Bote neto" : "Net pot", amount: Math.max(0, data.gross - costs), showZero: true },
  ];
}

export function receiptBreakdown(data: SplitReceiptData, language: Language) {
  const es = language === "es";
  const costs = [
    { label: data.activity === "ganking" ? TEXT[language].presetMounts : TEXT[language].presetRepairs, amount: -data.repair },
    {
      label: guildLabel(data, language, TEXT[language].presetTax), showZero: data.guildBps != null,
      amount: -(data.guildTax ?? 0),
    },
  ];
  if (data.repairsOrder === "after_tax") costs.reverse();
  const ledger = [
    { label: grossLabel(data, language), amount: data.gross, showZero: true },
    ...fixedCostLines(data, language),
    ...costs,
    { label: TEXT[language].boundRetained, amount: -(data.nontradableToGuild ?? 0) },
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
      label: TEXT[language].scoutPoolLabel,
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
  if (weightLabel(p)) parts.push((language === "es" ? "Peso " : "Weight ") + weightLabel(p));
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
  if (p.nontradableDeducted)
    parts.push("-" + formatSilver(p.nontradableDeducted, language) + " (" + TEXT[language].boundOffset + ")");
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

export function isGuildDeposit(data: SplitReceiptData) {
  return data.guildOnly ?? (data.distributable === 0 && !!data.guildTax && data.guildTax === Math.max(0, data.gross - (data.fixedCosts ?? 0)) - data.repair);
}

function depositSummary(data: SplitReceiptData, language: Language) {
  const missing = data.missingPlayers.filter(p => p.missingCount > 0);
  const items = missing.reduce((n, p) => n + p.missingCount, 0);
  const value = missing.reduce((n, p) => n + p.missingSilver, 0);
  const es = language === "es";
  const fmt = (n: number) => formatSilver(n, language);
  return {
    amount: data.guildTax ?? 0,
    zone: data.zone?.trim() || (data.title.includes(" · ") ? "" : data.title),
    activity: activityLabel(data.activity, language),
    pending: items ? [
      TEXT[language].missingLoot, fmt(missing.length) + (es ? " jugadores" : " players"),
      fmt(items) + (es ? " objetos" : " items"), value ? fmt(value) + (es ? " plata" : " silver") : "",
    ].filter(Boolean).join(" · ") : "",
  };
}

export function formatReceiptDiscordText(
  data: SplitReceiptData,
  language: Language,
) {
  const es = language === "es";
  const money = (n: number) => formatSilver(n, language);
  const pending = pendingPlayerNames(data.missingPlayers);
  const title = data.title || activityLabel(data.activity, language);
  if (isGuildDeposit(data)) {
    const deposit = depositSummary(data, language);
    return [
      ["**Endurance", deposit.activity, deposit.zone, (data.folioId ?? generateFolioId(title)) + "**"].filter(Boolean).join(" · "),
      [data.guildName, data.server && serverLabel(data.server, language), data.utcStamp].filter(Boolean).join(" · "),
      "**" + TEXT[language].guildDeposit + " · " + money(deposit.amount) + (es ? " plata**" : " silver**"),
      TEXT[language].participantsTitle + " " + money(data.players) + " · " + TEXT[language].openedChests + " " + money(data.objectives ?? 0),
      ...receiptBreakdown(data, language).ledger.filter(line => line.amount || ("showZero" in line && line.showZero))
        .map(line => line.label + " · " + money(line.amount)),
      deposit.pending,
    ].filter(Boolean).join("\n");
  }
  const { ledger, bonuses, redistributed, total, remainder, deficit } =
    receiptBreakdown(data, language);
  const lines = [
    `**Endurance · ${title} · ${data.folioId ?? generateFolioId(title)}**`,
    [
      data.guildName,
      data.server && serverLabel(data.server, language),
      data.utcStamp,
      objectiveSubtitle(data.activity, data.objectives, language),
    ]
      .filter(Boolean)
      .join(" · "),
    data.participants?.some(weightLabel) ? (es ? "**Reparto ponderado**" : "**Weighted split**") :
    `**${es ? "Pago base por persona" : "Base pay per player"} · ${money(data.perPerson)} ${es ? "plata" : "silver"}**`,
    "```text",
    ...[
      ...ledger,
      total,
      ...bonuses,
      ...(data.remainder === undefined ? [] : [remainder]),
      ...(deficit.amount ? [deficit] : []),
    ].filter(line => line === total || ("showZero" in line && line.showZero) || line.amount !== 0).map((line) => {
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
        pending.has(p.name.trim().toLowerCase()) ? TEXT[language].missingLoot : null,
        p.role !== "member" ? participantRoleLabel(p.role, language) : null,
        money(p.finalPayout),
        adjustment === "—" ? null : adjustment,
      ]
        .filter(Boolean)
        .join(" · "),
    );
  }
  const listed = new Set(data.participants?.map(p => p.name.trim().toLowerCase()));
  const unlisted = data.missingPlayers.filter(p => !listed.has(p.playerName.trim().toLowerCase()));
  const footer = pendingReturns(unlisted, language);
  if (footer) lines.push(footer);
  lines.push("```");
  return lines.join("\n");
}

function pendingReturns(players: ReceiptMissingPlayer[], language: Language) {
  const missing = players.filter(p => p.missingCount > 0);
  if (!missing.length) return "";
  return (
    TEXT[language].pendingChest + " " +
    missing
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
  castles: "/assets/banners/banner-39.jpg",
  zvz: "/assets/banners/banner-39.jpg",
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
// aspect ratio and banner editor drag bounds stay locked.
export function computeReceiptLayout(
  playerCount: number,
  summaryCount: number,
  hasPending: boolean,
): ReceiptLayoutGeometry {
  const edge = 52;
  const gap = 44;
  const ledgerY = 276;
  const count = silver(Math.trunc(playerCount));
  const [columns, width] = count <= 20 ? [1, 1000] : count <= 50 ? [2, 1400] :
    count <= 105 ? [3, 2000] : [4, 2560];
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

// Match Layout::column_span, including the short columns on uneven sheets.
export function receiptCell(index: number, count: number, columns: number) {
  const size = Math.floor(count / columns);
  const extra = count % columns;
  const longer = (size + 1) * extra;
  return index < longer
    ? { column: Math.floor(index / (size + 1)), row: index % (size + 1) }
    : { column: extra + Math.floor((index - longer) / size), row: (index - longer) % size };
}

export function objectiveSubtitle(activity: ActivityProfile, count: number | undefined, language: Language) {
  if (!count) return "";
  const t = TEXT[language];
  const unit = activity === "castles"
    ? count === 1 ? t.oneCastleChest : t.manyCastleChests
    : count === 1 ? t.oneObjective : t.manyObjectives;
  return formatSilver(count, language) + " " + unit;
}

export function computeReceiptLayoutFromData(
  data: SplitReceiptData,
  language: Language,
): ReceiptLayoutGeometry {
  const spec = receiptSpec(data, language);
  const nonZeroSummary = spec.summary.length;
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
  const activity = activityLabel(data.activity, language);
  // The PNG already prints the UTC stamp in the right column.
  const title = data.activity === "castles" && data.title.startsWith(activity + " · ")
    ? activity : data.title.trim() || activity;
  const { remainder } = receiptBreakdown(data, language);
  const costs = [
    { label: data.activity === "ganking" ? TEXT[language].presetMounts : TEXT[language].presetRepairs, amount: -data.repair },
    { label: guildLabel(data, language, TEXT[language].taxShort), amount: -(data.guildTax ?? 0), showZero: data.guildBps != null },
  ];
  if (data.repairsOrder === "after_tax") costs.reverse();
  const adjustments = [
    ...costs,
    { label: TEXT[language].boundRetained, amount: -(data.nontradableToGuild ?? 0) },
    { label: "Caller", amount: data.callerSilver },
    { label: TEXT[language].presetScouts, amount: data.scoutsTotalSilver },
    { label: es ? "Multas" : "Fines", amount: -(data.penaltiesToGuildBank ?? 0) },
    { label: es ? "Redistribuido" : "Redistributed", amount: data.penaltiesRedistributed ?? 0 },
    { label: data.remainder ? (es ? "Resto" : "Remainder") : (es ? "Asignado" : "Allocated"),
      amount: remainder.amount },
    { label: es ? "Sin cubrir" : "Uncovered", amount: data.uncoveredExpenses ?? 0 },
  ].filter(line => Number.isSafeInteger(line.amount) && (line.amount !== 0 || ("showZero" in line && line.showZero)));
  const gross = { label: grossLabel(data, language), amount: data.gross, showZero: true };
  const costsSummary = fixedCostLines(data, language);
  // Native receipts allow 32 ledger entries. Keep the full list in history and Discord.
  const summary = [
    gross,
    ...(costsSummary.length + adjustments.length < 32 ? costsSummary :
      fixedCostLines({ ...data, costs: undefined }, language)),
    ...adjustments,
  ];

  const pending = pendingPlayerNames(data.missingPlayers);
  const guild = data.guildName?.trim();
  const region = data.server ? serverLabel(data.server, language) : "";
  if (isGuildDeposit(data)) {
    const deposit = depositSummary(data, language);
    return {
      language, deposit: true, context: [guild || "Endurance", region].filter(Boolean).join(" · "),
      title: deposit.activity + (data.guildBps === 10000 ? " · 100%" : ""), subtitle: deposit.zone, stamp: data.utcStamp,
      folio: data.folioId || generateFolioId(title), players: data.players, base: data.objectives ?? 0,
      total: deposit.amount, summary: [gross, {
        label: es ? "Gastos totales" : "Total expenses", amount: -((data.fixedCosts ?? 0) + data.repair),
      }], payouts: [], pending: "",
    };
  }
  return {
    language,
    context: [guild || "Endurance", region].filter(Boolean).join(" · "),
    title,
    stamp: data.utcStamp,
    subtitle: [
      objectiveSubtitle(data.activity, data.objectives, language),
      data.participants?.some(weightLabel) && (es ? "Base al 100%" : "Base at 100%"),
    ].filter(Boolean).join(" · "),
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
        badge: [role, weightLabel(p), adjustment, p.nontradableDeducted
          ? TEXT[language].boundBags + " −" + formatSilver(p.nontradableDeducted, language)
          : ""].filter(Boolean).join(" · "),
        attention: fineAmount > 0,
        pending: pending.has(p.name.trim().toLowerCase()) ? TEXT[language].missingLoot : "",
      };
    }),
    pending: data.participants?.some(p => pending.has(p.name.trim().toLowerCase()))
      ? "" : pendingReturns(data.missingPlayers, language),
  };
}

// The audit export follows the pending filter independently of name search. A chest clearing is informational and never a pending return.
export function auditReceiptSpec(
  report: AuditReport,
  activity: ActivityProfile,
  language: Language,
  title: string,
  guildName: string | undefined,
  objectives: number,
  stamp: string,
  filter: boolean | "delivered" = false,
) {
  const t = TEXT[language];
  const players = auditRows(reviewPlayers(report), filter);
  const labels = [t.auditPending, t.auditLosses, t.auditComplete, t.chestClearing];
  const payouts = players.map((row) => {
    // Standalone logs already carry net withdrawals in items. reviewPlayers
    // exposes separate withdrawals only for audits with live pickups.
    const missing = row.items.filter(item => item.quantity_missing > 0 && !item.clearing_sweep);
    const withdrawals = row.withdrawals.filter(item => !item.clearing_sweep && item.net_withdrawn > 0);
    const amount = row.missing + row.pendingWithdrawals;
    const badge = amount && !row.missing ? t.auditWithdrew : labels[row.status];
    return {
      name: row.name, amount, badge, attention: amount > 0,
      silver: row.missingSilver,
      missing: [
        ...missing.map(item => formatSilver(item.quantity_missing, language) + "× " + itemName(item)),
        ...withdrawals.map(item => formatSilver(item.net_withdrawn, language) + "× " + itemName(item)),
      ],
    };
  });
  const pending = payouts.reduce((n, p) => n + p.amount, 0);
  return {
    language, audit: true,
    headings: {
      items: t.auditItemUnits, silver: t.pendingSilver, detail: t.auditMissingDetail,
      pending: t.auditPendingItems, players: t.participantsTitle,
    },
    context: guildName?.trim() || "Endurance",
    title: title || activityLabel(activity, language),
    subtitle: objectiveSubtitle(activity, objectives, language),
    stamp, folio: generateFolioId(title + stamp),
    base: pending, players: players.length,
    total: payouts.reduce((sum, p) => sum + p.silver, 0),
    summary: [
      { label: t.auditDeposited, amount: players.reduce((n, p) => n + p.deposited, 0) },
      { label: t.auditPendingPlayers, amount: payouts.filter((p) => p.attention).length },
      { label: t.chestClearing, amount: players.filter((p) => p.clearingOnly).length },
    ],
    payouts,
    pending: "",
  };
}
