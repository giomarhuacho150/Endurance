import pandoraLogo from "../assets/pandora-logo.webp";
import { activityLabel, formatSilver, serverLabel } from "./i18n";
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
}

interface ExtendedSplitMetadataV2 {
  version: 2;
  guildName?: string;
  remainder?: number;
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
}

function parseExtendedSplitMeta(raw: string): ExtendedSplitMetadataV2 | null {
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      parsed.version === 2
    ) {
      const missingPlayers = Array.isArray(parsed.missingPlayers)
        ? parsed.missingPlayers.filter(
            (item: unknown): item is ReceiptMissingPlayer =>
              Boolean(item) &&
              typeof (item as ReceiptMissingPlayer).playerName === "string" &&
              typeof (item as ReceiptMissingPlayer).missingCount === "number",
          )
        : [];
      const participants = Array.isArray(parsed.participants)
        ? (parsed.participants as SplitParticipantPayout[])
        : [];
      return {
        version: 2,
        guildName:
          typeof parsed.guildName === "string" ? parsed.guildName : undefined,
        remainder: parsed.remainder,
        scoutPct: parsed.scoutPct,
        repairsOrder: parsed.repairsOrder,
        uncoveredExpenses: parsed.uncoveredExpenses,
        guildTax: parsed.guildTax,
        totalDeductions: parsed.totalDeductions,
        folioId:
          typeof parsed.folioId === "string" ? parsed.folioId : undefined,
        server: parsed.server as AlbionServer | undefined,
        missingPlayers,
        fineDestination:
          parsed.fineDestination === "guild_bank"
            ? "guild_bank"
            : "redistribute",
        totalPenaltiesSilver: Number(parsed.totalPenaltiesSilver) || 0,
        penaltiesToGuildBank: Number(parsed.penaltiesToGuildBank) || 0,
        penaltiesRedistributed: Number(parsed.penaltiesRedistributed) || 0,
        participants,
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
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ReceiptMissingPlayer =>
        Boolean(item) &&
        typeof item.playerName === "string" &&
        typeof item.missingCount === "number",
    );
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
    title: record.title,
    activity: record.activity_type,
    utcStamp: record.utc_stamp,
    totalDeductions: v2?.totalDeductions,
    guildTax: v2?.guildTax,
    uncoveredExpenses: v2?.uncoveredExpenses,
    repairsOrder: v2?.repairsOrder,
    scoutPct: v2?.scoutPct,
    gross: record.gross_silver,
    repair: record.bank_repair_silver,
    netAfterRepair: record.net_chest_silver,
    players: record.participants_count,
    partyCap: record.party_cap,
    callerPct: record.caller_pct,
    callerSilver: record.caller_silver,
    activeScouts: record.scout_count,
    scoutsTotalSilver: record.scouts_total_silver,
    perScoutSilver: record.per_scout_silver,
    distributable: record.distributable_silver,
    perPerson: record.per_person_silver,
    missingPlayers: v2
      ? v2.missingPlayers
      : parseMissingPlayersJson(record.missing_players_json),
    fineDestination: v2?.fineDestination,
    totalPenaltiesSilver: v2?.totalPenaltiesSilver,
    penaltiesToGuildBank: v2?.penaltiesToGuildBank,
    penaltiesRedistributed: v2?.penaltiesRedistributed,
    participants: v2?.participants,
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
    server: summary.server,
    missingPlayers: summary.missingPlayers,
    fineDestination: summary.fineDestination,
    totalPenaltiesSilver: summary.totalPenaltiesSilver,
    penaltiesToGuildBank: summary.penaltiesToGuildBank,
    penaltiesRedistributed: summary.penaltiesRedistributed,
    participants: summary.participants,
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
  const remainder = {
    label: es ? "Sin repartir" : "Unallocated",
    amount: data.remainder ?? 0,
  };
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
  if (p.roleBonusSilver)
    parts.push("+" + formatSilver(p.roleBonusSilver, language));
  const fine = language === "es" ? "multa" : "fine";
  if (p.penaltySilver) {
    parts.push(
      "-" +
        formatSilver(p.penaltySilver, language) +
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
    `**${es ? "Pago por persona" : "Pay per player"} · ${money(data.perPerson)} ${es ? "plata" : "silver"}**`,
    "```text",
    ...[
      ...ledger,
      total,
      ...bonuses,
      ...(data.remainder === undefined ? [] : [remainder]),
      ...(deficit.amount ? [deficit] : []),
    ].map((line) => {
      const sign = line === redistributed && line.amount > 0 ? "+" : "";
      return line.label.padEnd(27) + (sign + money(line.amount)).padStart(17);
    }),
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
        participantRoleLabel(p.role, language),
        money(p.finalPayout),
        adjustment === "—" ? null : adjustment,
        p.unpaidDebt ? (es ? "Deuda " : "Debt ") + money(p.unpaidDebt) : null,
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

function truncateText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}...`).width > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return `${cut}...`;
}

export const activityBanners: Record<ActivityProfile, string> = {
  world_boss: "/assets/banners/banner-21.jpg",
  avalonian: "/assets/banners/banner-19.jpg",
  ganking: "/assets/banners/banner-07.jpg",
  tracking: "/assets/banners/banner-01.jpg",
  static_dungeon: "/assets/banners/banner-17.jpg",
  zvz: "/assets/banners/banner-05.jpg",
};

export async function renderReceiptToCanvas(
  data: SplitReceiptData,
  language: Language,
) {
  const es = language === "es";
  const money = (n: number) => formatSilver(n, language);
  const ui = '"Plus Jakarta Sans Variable", sans-serif';
  const display = '"Space Grotesk Variable", sans-serif';
  const logo = new Image();
  logo.src = pandoraLogo;
  const banner = new Image();
  banner.src = activityBanners[data.activity];
  const [hasBanner] = await Promise.all([
    banner.decode().then(() => true, () => false),
    logo.decode(),
    document.fonts.load(`600 16px ${ui}`, "Reparación"),
    document.fonts.load(`700 48px ${display}`, "Pago 0123456789"),
  ]);
  const rows = data.participants ?? [];
  const { ledger, bonuses, redistributed, total, remainder, deficit } =
    receiptBreakdown(data, language);
  const width = 880;
  const tableY = 480 + (deficit.amount ? 32 : 0);
  // Keep the fine bonus on its own line even after a long penalty reason.
  const payouts = rows.map((player) => {
    const adjustments = adjustmentLines(player, language);
    const lines = adjustments.length + (player.unpaidDebt ? 1 : 0);
    return { player, adjustments, lines, height: Math.max(64, lines * 20 + 20) };
  });
  const footerY =
    tableY +
    (rows.length ? 40 + payouts.reduce((sum, row) => sum + row.height, 0) : 0) +
    (data.missingPlayers.length ? 44 : 0);
  const height = footerY + 56;
  // Bound memory for large guild rosters while keeping normal receipts at 2×.
  const scale = Math.min(
    2,
    16000 / height,
    Math.sqrt(16000000 / (width * height)),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx)
    throw new Error(
      es ? "No se pudo crear el comprobante." : "Could not render receipt.",
    );
  ctx.scale(scale, scale);
  ctx.textBaseline = "middle";
  const ink = "#F4F4F5",
    muted = "#D4D4D8";
  const left = 36,
    right = width - left;
  const rect = (y: number, h: number, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(0, y, width, h);
  };
  const text = (
    value: string,
    x: number,
    y: number,
    size: number,
    color = ink,
    bold = false,
    align: CanvasTextAlign = "left",
    maxWidth = width,
  ) => {
    ctx.font = bold ? `700 ${size}px ${display}` : `500 ${size}px ${ui}`;
    ctx.textAlign = align;
    ctx.fillStyle = color;
    ctx.fillText(truncateText(ctx, value, maxWidth), x, y);
  };
  // Canvas has no font-variant-numeric property. Give every digit the same advance.
  const figure = (
    value: string,
    x: number,
    y: number,
    size: number,
    maxWidth: number,
    align: "right" | "left" = "right",
    color = ink,
  ) => {
    ctx.font = `700 ${size}px ${display}`;
    const digit = ctx.measureText("0").width;
    const advances = Array.from(value, (c) =>
      /[0-9]/.test(c) ? digit : ctx.measureText(c).width,
    );
    const span = advances.reduce((sum, advance) => sum + advance, 0);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(Math.min(1, maxWidth / span), 1);
    ctx.fillStyle = color;
    ctx.textAlign = "center";
    let offset = align === "right" ? -span : 0;
    advances.forEach((advance, i) => {
      ctx.fillText(value[i], offset + advance / 2, 0);
      offset += advance;
    });
    ctx.restore();
  };
  rect(0, height, "#161B26");
  if (hasBanner) {
    const cover = Math.max(width / banner.naturalWidth, height / banner.naturalHeight);
    const w = banner.naturalWidth * cover;
    const h = banner.naturalHeight * cover;
    ctx.drawImage(banner, (width - w) / 2, (height - h) / 2, w, h);

    // Anchor the fade to the hero, independent of the roster length.
    const headerEnd = 226 / height;
    const scrim = ctx.createLinearGradient(0, 0, 0, height);
    scrim.addColorStop(0, "#161B2699");
    scrim.addColorStop(headerEnd * 0.45, "#161B267A");
    scrim.addColorStop(headerEnd * 0.82, "#161B2699");
    scrim.addColorStop(headerEnd, "#161B26DB");
    scrim.addColorStop(1, "#161B26E6");
    ctx.fillStyle = scrim;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.save();
  ctx.shadowColor = "#161B26";
  ctx.shadowBlur = 3 * scale;
  ctx.shadowOffsetY = scale;
  ctx.drawImage(logo, left, 28, 54, 54);
  const headingX = left + 70;
  const title = data.title || activityLabel(data.activity, language);
  text(
    ["Pandora", data.guildName, data.server && serverLabel(data.server, language)]
      .filter(Boolean).join(" · "),
    headingX, 40, 15, "#E4E4E7", false, "left", 510,
  );
  text(title, headingX, 70, 25, ink, true, "left", 510);
  text(data.folioId ?? generateFolioId(data.title), right, 40, 18, ink, true, "right");
  text(data.utcStamp, right, 70, 14, "#E4E4E7", false, "right");
  text(es ? "Pago por persona · plata" : "Pay per player · silver", left, 124, 17, ink);
  figure(money(data.perPerson), left, 177, 60, 630, "left", "#FFFFFF");
  text(es ? "Participantes" : "Participants", right, 124, 15, "#E4E4E7", false, "right");
  figure(String(data.players), right, 177, 36, 140);
  ctx.restore();

  const renderColumn = (lines: typeof ledger, x: number) => {
    lines.forEach((line, i) => {
      const y = 262 + i * 34;
      text(line.label, x, y, 15, muted);
      const sign = line === redistributed && line.amount > 0 ? "+" : "";
      figure(sign + money(line.amount), x + 378, y, 18, 194);
    });
  };
  renderColumn(ledger, left);
  renderColumn(
    data.remainder === undefined ? bonuses : [...bonuses, remainder],
    right - 378,
  );
  rect(398, tableY - 414, "rgba(255,255,255,0.06)");
  text(total.label, left, 431, 19, ink, true);
  figure(money(total.amount), right, 431, 26, 420);
  if (deficit.amount) {
    text(deficit.label, left, 463, 15, "#D9535F");
    figure(money(deficit.amount), right, 463, 16, 420, "right", "#D9535F");
  }
  let y = tableY;
  if (rows.length) {
    text(es ? "Jugador" : "Player", left, y + 20, 14, muted);
    text(es ? "Ajustes" : "Adjustments", 300, y + 20, 14, muted);
    text(es ? "Pago final" : "Final payout", right, y + 20, 14, muted, false, "right");
    y += 40;
    payouts.forEach(({ player, adjustments, lines, height }, index) => {
      const mid = y + height / 2;
      if (index % 2) rect(y, height, "rgba(255,255,255,0.025)");
      text(player.name, left, mid - 10, 18, ink, true, "left", 244);
      text(participantRoleLabel(player.role, language), left, mid + 12, 14, muted);
      const first = mid - (lines - 1) * 10;
      adjustments.forEach((line, i) => {
        text(line, 300, first + i * 20, 14, "#D4D4D8", false, "left", 320);
      });
      if (player.unpaidDebt)
        text(
          (es ? "Deuda · " : "Debt · ") + money(player.unpaidDebt),
          300, first + adjustments.length * 20, 14, "#D9535F",
        );
      figure(money(player.finalPayout), right, mid, 20, 208);
      y += height;
    });
  }
  if (data.missingPlayers.length)
    text(pendingReturns(data, language), left, y + 22, 14, muted, false, "left", right - left);
  text(es ? "Comprobante de reparto" : "Loot split receipt", left, footerY + 28, 14, muted);
  text(es ? "Importes en plata" : "Amounts in silver", right, footerY + 28, 14, muted, false, "right");
  return canvas;
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), "image/png");
  });
}

function slugifyFilename(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 42);
}

export async function downloadReceiptPng(
  data: SplitReceiptData,
  language: Language,
): Promise<boolean> {
  const canvas = await renderReceiptToCanvas(data, language);
  const blob = await canvasToPngBlob(canvas);
  if (!blob) return false;

  const slug = slugifyFilename(data.title || data.activity) || "reparto";
  const datePart = data.utcStamp.slice(0, 10).replace(/[^0-9-]/g, "") || "utc";
  const filename = `pandora-liquidacion-${slug}-${datePart}.png`;

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
  return true;
}

export async function copyReceiptImage(
  data: SplitReceiptData,
  language: Language,
): Promise<boolean> {
  if (
    typeof navigator === "undefined" ||
    !navigator.clipboard ||
    typeof navigator.clipboard.write !== "function" ||
    typeof ClipboardItem === "undefined"
  ) {
    return false;
  }

  const canvas = await renderReceiptToCanvas(data, language);
  const blob = await canvasToPngBlob(canvas);
  if (!blob) return false;

  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    return true;
  } catch {
    return false;
  }
}
