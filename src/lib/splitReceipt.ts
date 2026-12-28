import { activityLabel, formatSilver, serverLabel } from "./i18n";
import type {
  ActivityProfile,
  AlbionServer,
  Language,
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
      return language === "es" ? "Miembro" : "Member";
  }
}

// Only legacy receipts treated reserved role pools as deductions.
export function receiptDeductions(data: SplitReceiptData): number {
  return (
    data.totalDeductions ??
    data.repair +
      data.callerSilver +
      data.scoutsTotalSilver +
      (data.penaltiesToGuildBank ?? 0)
  );
}

export function receiptLines(data: SplitReceiptData, language: Language) {
  const es = language === "es";
  const lines: {
    label: string;
    value: string;
    tone: "amber" | "rose" | "muted";
  }[] = [];
  const amount = (v: number) =>
    formatSilver(v, language) + (es ? " plata" : " silver");
  if (data.repair)
    lines.push({
      label: es ? "Reparaciones" : "Repairs",
      value: "-" + amount(data.repair),
      tone: "rose",
    });
  if (data.guildTax)
    lines.splice(data.repairsOrder === "after_tax" ? 0 : lines.length, 0, {
      label: es ? "Impuesto del gremio" : "Guild tax",
      value: "-" + amount(data.guildTax),
      tone: "rose",
    });
  if (data.penaltiesToGuildBank)
    lines.push({
      label: es ? "Multas al banco" : "Fines to guild bank",
      value: "-" + amount(data.penaltiesToGuildBank),
      tone: "rose",
    });
  if (data.uncoveredExpenses)
    lines.push({
      label: es ? "Reparaciones sin cubrir" : "Uncovered repairs",
      value: amount(data.uncoveredExpenses),
      tone: "muted",
    });
  const sign = data.totalDeductions === undefined ? "-" : "+";
  if (data.callerSilver)
    lines.push({
      label: "Caller" + (data.callerPct ? " (" + data.callerPct + "%)" : ""),
      value: sign + amount(data.callerSilver),
      tone: "amber",
    });
  if (data.scoutsTotalSilver)
    lines.push({
      label:
        "Scouts ×" +
        data.activeScouts +
        (data.scoutPct ? " (" + data.scoutPct + "%)" : ""),
      value: sign + amount(data.scoutsTotalSilver),
      tone: "amber",
    });
  return lines;
}

export function formatParticipantAdjustment(
  p: SplitParticipantPayout,
  language: Language,
): string {
  const parts: string[] = [];
  if (p.roleBonusSilver)
    parts.push("+" + formatSilver(p.roleBonusSilver, language));
  if (p.penaltySilver) {
    parts.push(
      "-" +
        formatSilver(p.penaltySilver, language) +
        (p.penaltyKind === "percent" ? " (" + p.penaltyValue + "%)" : ""),
    );
    if (p.penaltyReason) parts.push(p.penaltyReason);
  }
  if (p.bonusSilver)
    parts.push("+" + formatSilver(p.bonusSilver, language) + " (redist.)");
  return parts.join(" · ") || "—";
}

function padRight(label: string, width: number): string {
  return label.length >= width
    ? label
    : label + " ".repeat(width - label.length);
}

function padLeft(value: string, width: number): string {
  return value.length >= width
    ? value
    : " ".repeat(width - value.length) + value;
}

function clipStr(value: string, maxLen: number): string {
  if (value.length <= maxLen) return value;
  return `${value.slice(0, Math.max(1, maxLen - 1))}…`;
}

/**
 * Generates an aligned, zero-emoji Discord transparency codeblock listing summary totals
 * plus each participant's role, penalty/motive, and exact final payout when present.
 */
export function formatReceiptDiscordText(
  data: SplitReceiptData,
  language: Language,
): string {
  const isEs = language === "es";
  const actLabel = activityLabel(data.activity, language);
  const displayTitle = data.title.trim() || actLabel;
  const folio =
    data.folioId || generateFolioId(`${data.title}-${data.utcStamp}`);
  const srvLabel = data.server ? serverLabel(data.server, language) : null;
  const participants = data.participants ?? [];
  const totalDeductions = receiptDeductions(data);

  const silverUnit = isEs ? "plata" : "silver";
  const divider =
    "----------------------------------------------------------------";
  const labelW = 22;
  const valW = 16;

  const row = (label: string, amountText: string, extra = "") =>
    `${padRight(label, labelW)}: ${padLeft(amountText, valW)} ${silverUnit}${extra ? `  ${extra}` : ""}`;

  const lines: string[] = [];
  lines.push(
    isEs
      ? `**Pandora — Liquidación de Reparto (${folio})**`
      : `**Pandora — Guild Settlement Sheet (${folio})**`,
  );
  lines.push("```text");
  lines.push(
    `${padRight(isEs ? "Actividad" : "Activity", labelW)}: ${displayTitle} (${actLabel})`,
  );
  if (srvLabel) {
    lines.push(
      `${padRight(isEs ? "Servidor" : "Server", labelW)}: ${srvLabel}`,
    );
  }
  lines.push(
    `${padRight(isEs ? "Fecha UTC" : "UTC Date", labelW)}: ${data.utcStamp}   Folio: ${folio}`,
  );
  lines.push(divider);
  lines.push(
    row(
      isEs ? "Cofre bruto" : "Gross chest",
      formatSilver(data.gross, language),
    ),
  );
  for (const line of receiptLines(data, language)) {
    lines.push(
      padRight(line.label, labelW) + "  " + padLeft(line.value, valW + 7),
    );
  }
  if (totalDeductions > 0) {
    lines.push(
      row(
        isEs ? "Deducciones totales" : "Total deductions",
        `-${formatSilver(totalDeductions, language)}`,
      ),
    );
  }
  lines.push(
    row(
      isEs ? "Neto repartible" : "Net distributable",
      formatSilver(data.distributable, language),
    ),
  );
  lines.push(
    row(
      isEs ? "Pago base / persona" : "Base payout / player",
      formatSilver(data.perPerson, language),
      `(${data.players} ${
        data.players === 1
          ? isEs
            ? "persona"
            : "player"
          : isEs
            ? "personas"
            : "players"
      })`,
    ),
  );

  if (participants.length > 0) {
    lines.push(divider);
    lines.push(
      isEs ? "DESGLOSE INDIVIDUAL DE PAGOS" : "INDIVIDUAL PAYOUT BREAKDOWN",
    );
    const nameW = 18;
    const roleW = 8;
    const adjW = 24;
    const payW = 14;
    lines.push(
      `${padRight(isEs ? "Jugador" : "Player", nameW)} ${padRight(isEs ? "Rol" : "Role", roleW)} ${padRight(isEs ? "Ajuste / Motivo" : "Adjustment / Reason", adjW)} ${padLeft(isEs ? "Pago final" : "Final pay", payW)}`,
    );
    lines.push(divider);
    for (const p of participants) {
      const roleStr = participantRoleLabel(p.role, language);
      const adjStr = formatParticipantAdjustment(p, language);
      lines.push(
        `${padRight(clipStr(p.name, nameW), nameW)} ${padRight(clipStr(roleStr, roleW), roleW)} ${padRight(clipStr(adjStr, adjW), adjW)} ${padLeft(formatSilver(p.finalPayout, language), payW)}`,
      );
    }
    if ((data.totalPenaltiesSilver ?? 0) > 0) {
      lines.push(divider);
      const destLabel =
        data.fineDestination === "guild_bank"
          ? isEs
            ? "Destino de multas: Banco del gremio"
            : "Fine destination: Guild bank"
          : isEs
            ? "Destino de multas: Redistribuido entre el resto"
            : "Fine destination: Redistributed to party";
      lines.push(
        `${destLabel} (${formatSilver(data.totalPenaltiesSilver ?? 0, language)} ${silverUnit})`,
      );
    }
  }

  if (data.missingPlayers.length > 0) {
    lines.push(divider);
    const missingText = data.missingPlayers
      .map((m) => `${m.playerName} (${m.missingCount})`)
      .join(", ");
    lines.push(
      `${isEs ? "Pendientes de devolver" : "Pending returns"}: ${missingText}`,
    );
  }

  lines.push(divider);
  lines.push(
    isEs
      ? "Pandora · Comprobante de transparencia"
      : "Pandora · Transparency receipt",
  );
  lines.push("```");
  return lines.join("\n");
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawPandoraShield(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
) {
  ctx.save();
  ctx.translate(x, y);
  const s = size / 32;
  ctx.scale(s, s);

  ctx.beginPath();
  ctx.moveTo(16, 2);
  ctx.lineTo(28, 7);
  ctx.lineTo(28, 16.5);
  ctx.quadraticCurveTo(28, 25, 16, 30);
  ctx.quadraticCurveTo(4, 25, 4, 16.5);
  ctx.lineTo(4, 7);
  ctx.closePath();
  ctx.fillStyle = "#161619";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(255,255,255,0.22)";
  ctx.stroke();

  ctx.fillStyle = "#F4F4F5";
  ctx.font = "700 16px 'Inter', system-ui, -apple-system, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("P", 16, 16.8);

  ctx.restore();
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

/**
 * Renders an executive matte-black Liquidación de Reparto to a 2x Retina HTML5 Canvas2D,
 * dynamically auto-sizing height to fit 10–50+ individual players cleanly.
 */
export function renderReceiptToCanvas(
  data: SplitReceiptData,
  language: Language,
): HTMLCanvasElement {
  const isEs = language === "es";
  const actLabel = activityLabel(data.activity, language);
  const displayTitle = data.title.trim() || actLabel;
  const folio =
    data.folioId || generateFolioId(`${data.title}-${data.utcStamp}`);
  const srvLabel = data.server ? serverLabel(data.server, language) : null;
  const participants = data.participants ?? [];
  const totalDeductions = receiptDeductions(data);

  const silverUnit = isEs ? "plata" : "silver";
  const deductionLines = receiptLines(data, language);
  const logicalWidth = participants.length > 0 ? 820 : 720;
  const outerPad = 24;
  const cardPad = 28;
  const headerH = 84;
  const metricStripH = 88;
  const dedRowH = 34;
  const dedSectionH =
    deductionLines.length > 0 ? 28 + deductionLines.length * dedRowH + 14 : 0;

  const tableHeaderH = 34;
  const tableRowH = 36;
  const hasRoster = participants.length > 0;
  const rosterSectionH = hasRoster
    ? 34 + tableHeaderH + participants.length * tableRowH + 16
    : 0;

  const hasMissing = data.missingPlayers.length > 0;
  const missingH = hasMissing ? 58 : 0;
  const footerH = 44;

  const cardHeight =
    cardPad +
    headerH +
    18 +
    metricStripH +
    (dedSectionH > 0 ? 18 + dedSectionH : 0) +
    (rosterSectionH > 0 ? 18 + rosterSectionH : 0) +
    (hasMissing ? 16 + missingH : 0) +
    18 +
    footerH +
    8;

  const logicalHeight = cardHeight + outerPad * 2;
  const dpr = 2;

  const canvas = document.createElement("canvas");
  canvas.width = logicalWidth * dpr;
  canvas.height = logicalHeight * dpr;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  ctx.scale(dpr, dpr);

  // Outer pure matte-black backdrop (#09090B)
  ctx.fillStyle = "#09090B";
  ctx.fillRect(0, 0, logicalWidth, logicalHeight);

  // Main settlement sheet (#111113)
  const cardX = outerPad;
  const cardY = outerPad;
  const cardW = logicalWidth - outerPad * 2;
  drawRoundedRect(ctx, cardX, cardY, cardW, cardHeight, 12);
  ctx.fillStyle = "#111113";
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(255,255,255,0.09)";
  ctx.stroke();

  const innerX = cardX + cardPad;
  const innerW = cardW - cardPad * 2;
  let y = cardY + cardPad;

  // HEADER: Left Pandora mark + Title + Activity/Server/UTC | Right Folio ID
  drawPandoraShield(ctx, innerX, y + 2, 32);

  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillStyle = "#A1A1AA";
  ctx.font = "600 10.5px 'Inter', system-ui, -apple-system, sans-serif";
  ctx.fillText(
    isEs ? "LIQUIDACIÓN DE REPARTO" : "GUILD SETTLEMENT SHEET",
    innerX + 44,
    y + 1,
  );

  ctx.fillStyle = "#FFFFFF";
  ctx.font = "700 20px 'Inter', system-ui, -apple-system, sans-serif";
  ctx.fillText(
    truncateText(ctx, displayTitle, innerW - 180),
    innerX + 44,
    y + 18,
  );

  // Meta subline: Activity · Server · UTC
  const metaParts = [actLabel];
  if (srvLabel) metaParts.push(srvLabel);
  metaParts.push(data.utcStamp);
  ctx.fillStyle = "#A1A1AA";
  ctx.font = "500 12px 'Inter', system-ui, -apple-system, sans-serif";
  ctx.fillText(metaParts.join("  ·  "), innerX + 44, y + 48);

  // Right Folio Pill
  ctx.font = "600 12px 'Inter', ui-monospace, SFMono-Regular, Menlo, monospace";
  const folioW = ctx.measureText(folio).width + 20;
  drawRoundedRect(ctx, innerX + innerW - folioW, y + 4, folioW, 26, 6);
  ctx.fillStyle = "#161619";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.12)";
  ctx.stroke();
  ctx.fillStyle = "#E4E4E7";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(folio, innerX + innerW - folioW / 2, y + 17.5);

  // Party count micro label under folio
  ctx.fillStyle = "#71717A";
  ctx.font = "500 11.5px 'Inter', system-ui, -apple-system, sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "top";
  const partyDisplay =
    data.partyCap !== null
      ? `${data.players}/${data.partyCap}`
      : `${data.players}`;
  ctx.fillText(
    `${partyDisplay} ${
      data.players === 1
        ? isEs
          ? "persona"
          : "player"
        : isEs
          ? "personas"
          : "players"
    }`,
    innerX + innerW,
    y + 38,
  );

  y += headerH;
  ctx.beginPath();
  ctx.moveTo(innerX, y);
  ctx.lineTo(innerX + innerW, y);
  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  ctx.stroke();

  // 4-METRIC STRIP WITH CRISP HAIRLINE DIVIDERS
  y += 18;
  drawRoundedRect(ctx, innerX, y, innerW, metricStripH, 8);
  ctx.fillStyle = "#161619";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  ctx.stroke();

  const metrics = [
    {
      label: isEs ? "Cofre bruto" : "Gross chest",
      value: formatSilver(data.gross, language),
      sub: silverUnit,
      color: "#F4F4F5",
    },
    {
      label: isEs ? "Deducciones" : "Deductions",
      value:
        totalDeductions > 0
          ? `-${formatSilver(totalDeductions, language)}`
          : "0",
      sub:
        totalDeductions > 0
          ? isEs
            ? "gastos / impuesto / multas"
            : "fees / tax / fines"
          : isEs
            ? "sin deducciones"
            : "none",
      color: totalDeductions > 0 ? "#D9535F" : "#A1A1AA",
    },
    {
      label: isEs ? "Neto repartible" : "Net distributable",
      value: formatSilver(data.distributable, language),
      sub: silverUnit,
      color: "#E4E4E7",
    },
    {
      label: isEs ? "Pago base / persona" : "Base payout / player",
      value: formatSilver(data.perPerson, language),
      sub: `${data.players} ${
        data.players === 1
          ? isEs
            ? "jugador"
            : "player"
          : isEs
            ? "jugadores"
            : "players"
      }`,
      color: "#D4B475",
    },
  ];

  const colW = innerW / 4;
  metrics.forEach((m, idx) => {
    const colX = innerX + idx * colW;
    if (idx > 0) {
      ctx.beginPath();
      ctx.moveTo(colX, y + 12);
      ctx.lineTo(colX, y + metricStripH - 12);
      ctx.strokeStyle = "rgba(255,255,255,0.08)";
      ctx.stroke();
    }
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = "#A1A1AA";
    ctx.font = "500 11px 'Inter', system-ui, -apple-system, sans-serif";
    ctx.fillText(m.label, colX + 16, y + 14);

    ctx.fillStyle = m.color;
    ctx.font = "700 19px 'Inter', system-ui, -apple-system, sans-serif";
    ctx.fillText(truncateText(ctx, m.value, colW - 28), colX + 16, y + 34);

    ctx.fillStyle = "#71717A";
    ctx.font = "500 11px 'Inter', system-ui, -apple-system, sans-serif";
    ctx.fillText(truncateText(ctx, m.sub, colW - 28), colX + 16, y + 62);
  });

  y += metricStripH;

  // Deductions and bonuses (only when deductions exist)
  if (deductionLines.length > 0) {
    y += 18;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = "#A1A1AA";
    ctx.font = "600 11px 'Inter', system-ui, -apple-system, sans-serif";
    ctx.fillText(
      isEs ? "Deducciones y bonos" : "Deductions and bonuses",
      innerX,
      y,
    );
    y += 22;

    deductionLines.forEach((line, idx) => {
      const rowTop = y + idx * dedRowH;
      if (idx > 0) {
        ctx.beginPath();
        ctx.moveTo(innerX, rowTop);
        ctx.lineTo(innerX + innerW, rowTop);
        ctx.strokeStyle = "rgba(255,255,255,0.06)";
        ctx.stroke();
      }
      const midY = rowTop + dedRowH / 2;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#D4D4D8";
      ctx.font = "500 12.5px 'Inter', system-ui, -apple-system, sans-serif";
      ctx.fillText(line.label, innerX + 2, midY);

      ctx.textAlign = "right";
      ctx.fillStyle =
        line.tone === "rose"
          ? "#D9535F"
          : line.tone === "amber"
            ? "#D4B475"
            : "#D4D4D8";
      ctx.font = "600 12.5px 'Inter', system-ui, -apple-system, sans-serif";
      ctx.fillText(line.value, innerX + innerW - 2, midY);
    });

    y += deductionLines.length * dedRowH + 14;
  }

  // INDIVIDUAL PAYOUT BREAKDOWN TABLE (when named participants exist)
  if (hasRoster) {
    y += 18;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = "#A1A1AA";
    ctx.font = "600 11px 'Inter', system-ui, -apple-system, sans-serif";
    ctx.fillText(
      isEs ? "DESGLOSE INDIVIDUAL DE PAGOS" : "INDIVIDUAL PAYOUT BREAKDOWN",
      innerX,
      y,
    );
    if ((data.totalPenaltiesSilver ?? 0) > 0) {
      ctx.textAlign = "right";
      ctx.fillStyle = "#71717A";
      ctx.font = "500 11px 'Inter', system-ui, -apple-system, sans-serif";
      ctx.fillText(
        data.fineDestination === "guild_bank"
          ? isEs
            ? "Multas → Banco del gremio"
            : "Fines → Guild bank"
          : isEs
            ? "Multas → Redistribuidas"
            : "Fines → Redistributed",
        innerX + innerW,
        y,
      );
    }

    y += 22;
    const tableHeight = tableHeaderH + participants.length * tableRowH;
    drawRoundedRect(ctx, innerX, y, innerW, tableHeight, 8);
    ctx.fillStyle = "#0D0D10";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.stroke();

    const colNameX = innerX + 14;
    const colRoleX = innerX + Math.round(innerW * 0.3);
    const colAdjX = innerX + Math.round(innerW * 0.44);
    const colPayRightX = innerX + innerW - 14;

    // Table header row
    const thMidY = y + tableHeaderH / 2;
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#71717A";
    ctx.font = "600 11px 'Inter', system-ui, -apple-system, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(isEs ? "Jugador" : "Player", colNameX, thMidY);
    ctx.fillText(isEs ? "Rol" : "Role", colRoleX, thMidY);
    ctx.fillText(
      isEs ? "Ajuste / Motivo" : "Adjustment / Reason",
      colAdjX,
      thMidY,
    );
    ctx.textAlign = "right";
    ctx.fillText(isEs ? "Pago final" : "Final payout", colPayRightX, thMidY);

    ctx.beginPath();
    ctx.moveTo(innerX, y + tableHeaderH);
    ctx.lineTo(innerX + innerW, y + tableHeaderH);
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.stroke();

    participants.forEach((p, idx) => {
      const rowTop = y + tableHeaderH + idx * tableRowH;
      if (idx > 0) {
        ctx.beginPath();
        ctx.moveTo(innerX, rowTop);
        ctx.lineTo(innerX + innerW, rowTop);
        ctx.strokeStyle = "rgba(255,255,255,0.05)";
        ctx.stroke();
      }
      if (idx % 2 === 1) {
        ctx.fillStyle = "rgba(255,255,255,0.015)";
        ctx.fillRect(innerX + 1, rowTop + 1, innerW - 2, tableRowH - 1);
      }

      const midY = rowTop + tableRowH / 2;

      // Player name
      ctx.textAlign = "left";
      ctx.fillStyle = "#F4F4F5";
      ctx.font = "600 12.5px 'Inter', system-ui, -apple-system, sans-serif";
      ctx.fillText(
        truncateText(ctx, p.name, colRoleX - colNameX - 12),
        colNameX,
        midY,
      );

      // Role
      ctx.fillStyle =
        p.role === "caller" || p.role === "scout" ? "#E4E4E7" : "#A1A1AA";
      ctx.font = "500 12px 'Inter', system-ui, -apple-system, sans-serif";
      ctx.fillText(participantRoleLabel(p.role, language), colRoleX, midY);

      // Adjustment / Motive
      const adjText = formatParticipantAdjustment(p, language);
      ctx.fillStyle =
        p.penaltySilver > 0
          ? "#D9535F"
          : p.bonusSilver > 0
            ? "#52B788"
            : "#52525B";
      ctx.font = "500 12px 'Inter', system-ui, -apple-system, sans-serif";
      ctx.fillText(
        truncateText(ctx, adjText, colPayRightX - colAdjX - 124),
        colAdjX,
        midY,
      );

      // Final payout
      ctx.textAlign = "right";
      ctx.fillStyle = p.finalPayout === 0 ? "#71717A" : "#F4F4F5";
      ctx.font = "600 13px 'Inter', system-ui, -apple-system, sans-serif";
      ctx.fillText(
        `${formatSilver(p.finalPayout, language)}`,
        colPayRightX,
        midY,
      );
    });

    y += tableHeight + 12;
  }

  // Missing returns banner
  if (hasMissing) {
    y += 16;
    drawRoundedRect(ctx, innerX, y, innerW, missingH, 8);
    ctx.fillStyle = "rgba(217,83,95,0.08)";
    ctx.fill();
    ctx.strokeStyle = "rgba(217,83,95,0.28)";
    ctx.stroke();

    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = "#D9535F";
    ctx.font = "600 11.5px 'Inter', system-ui, -apple-system, sans-serif";
    ctx.fillText(
      isEs ? "Pendientes de devolver al cofre" : "Pending item returns",
      innerX + 14,
      y + 11,
    );

    const listText = data.missingPlayers
      .map((m) => `${m.playerName} (${m.missingCount})`)
      .join("  ·  ");
    ctx.fillStyle = "#E4A3A9";
    ctx.font = "500 12px 'Inter', system-ui, -apple-system, sans-serif";
    ctx.fillText(truncateText(ctx, listText, innerW - 28), innerX + 14, y + 31);

    y += missingH;
  }

  // Footer seal
  y += 18;
  ctx.beginPath();
  ctx.moveTo(innerX, y);
  ctx.lineTo(innerX + innerW, y);
  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  ctx.stroke();

  const footerMidY = y + footerH / 2 + 2;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#71717A";
  ctx.font = "500 11.5px 'Inter', system-ui, -apple-system, sans-serif";
  ctx.fillText(
    isEs
      ? "Pandora · Comprobante de transparencia"
      : "Pandora · Transparency receipt",
    innerX,
    footerMidY,
  );

  ctx.textAlign = "right";
  ctx.font =
    "500 11.5px 'Inter', ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillText(`${folio}  ·  ${data.utcStamp}`, innerX + innerW, footerMidY);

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
  const canvas = renderReceiptToCanvas(data, language);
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

  const canvas = renderReceiptToCanvas(data, language);
  const blob = await canvasToPngBlob(canvas);
  if (!blob) return false;

  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    return true;
  } catch {
    return false;
  }
}
