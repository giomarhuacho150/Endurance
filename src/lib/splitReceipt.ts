import { activityLabel, formatSilver, serverLabel } from "./i18n";
import type { ActivityProfile, AlbionServer, Language } from "../types/pandora";

export type SplitParticipantRole = "member" | "caller" | "scout";
export type PenaltyKind = "none" | "percent" | "fixed";
export type FineDestinationMode = "redistribute" | "guild_bank";

export interface SplitParticipantInputRow {
  id: string;
  name: string;
  included?: boolean;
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
    case "caller":
      return "Caller";
    case "scout":
      return "Scout";
    default:
      return language === "es" ? "Miembro" : "Member";
  }
}

export interface ExecutiveSplitComputation {
  gross: number;
  repair: number;
  netAfterRepair: number;
  callerPct: number;
  callerSilver: number;
  activeScouts: number;
  scoutsTotalSilver: number;
  perScoutSilver: number;
  distributable: number;
  players: number;
  totalParticipants: number;
  includedNamedCount: number;
  unnamedMembersCount: number;
  perPerson: number;
  totalDeductions: number;
  fineDestination: FineDestinationMode;
  totalPenaltiesSilver: number;
  penaltiesToGuildBank: number;
  penaltiesRedistributed: number;
  participants: SplitParticipantPayout[];
}

/**
 * Computes exact headcount, auto-roster, or hybrid (total participants + named exceptions)
 * payouts with roles (Miembro / Caller / Scout), percentage or fixed penalties,
 * and penalty destination (redistribute vs guild bank).
 */
export function computeExecutiveSplit(params: {
  chestSilver: number;
  bankRepair: number;
  peopleCount: number;
  callerPct: number;
  hasScouts: boolean;
  scoutCount: number;
  scoutPayKind: "fixed" | "percent";
  scoutFixedPerScout: number;
  scoutTotalPct: number;
  roster: SplitParticipantInputRow[];
  fineDestination: FineDestinationMode;
  language?: Language;
}): ExecutiveSplitComputation {
  const isEs = (params.language ?? "es") === "es";
  const gross = Math.max(0, Math.trunc(params.chestSilver || 0));
  const repair = Math.min(gross, Math.max(0, Math.trunc(params.bankRepair || 0)));
  const netAfterRepair = Math.max(0, gross - repair);

  const safeCallerPct = Math.min(50, Math.max(0, Number(params.callerPct) || 0));
  const callerBps = Math.round(safeCallerPct * 100);
  const callerSilver = Math.floor((netAfterRepair * callerBps) / 10_000);
  const afterCaller = Math.max(0, netAfterRepair - callerSilver);

  const includedRoster = params.roster
    .filter((row) => row.included !== false)
    .map((row) => ({ ...row, name: row.name.trim() }))
    .filter((row) => row.name.length > 0);

  const includedNamedCount = includedRoster.length;
  const totalParticipants = Math.min(
    200,
    Math.max(1, Math.max(Math.trunc(params.peopleCount || 1), includedNamedCount)),
  );
  const unnamedMembersCount = Math.max(0, totalParticipants - includedNamedCount);

  const namedScouts = includedRoster.filter((r) => r.role === "scout");
  const namedCallers = includedRoster.filter((r) => r.role === "caller");

  const activeScouts = params.hasScouts
    ? Math.min(20, Math.max(1, Math.trunc(params.scoutCount || namedScouts.length || 1)))
    : 0;

  let scoutsTotalSilver = 0;
  let perScoutSilver = 0;
  if (activeScouts > 0) {
    if (params.scoutPayKind === "fixed") {
      const rawTotal =
        Math.max(0, Math.trunc(params.scoutFixedPerScout || 0)) * activeScouts;
      scoutsTotalSilver = Math.min(afterCaller, rawTotal);
      perScoutSilver = Math.floor(scoutsTotalSilver / activeScouts);
    } else {
      const safeScoutPct = Math.min(50, Math.max(0, Number(params.scoutTotalPct) || 0));
      const scoutBps = Math.round(safeScoutPct * 100);
      scoutsTotalSilver = Math.min(
        afterCaller,
        Math.floor((afterCaller * scoutBps) / 10_000),
      );
      perScoutSilver = Math.floor(scoutsTotalSilver / activeScouts);
    }
  }

  const distributable = Math.max(0, afterCaller - scoutsTotalSilver);

  // Named scouts receiving dedicated scout pay do not also draw from the main member pool.
  const scoutsUseDedicatedPay = activeScouts > 0 && scoutsTotalSilver > 0;
  const namedNonScoutCount = includedNamedCount - namedScouts.length;
  const nonScoutTotalCount = namedNonScoutCount + unnamedMembersCount;

  const players =
    scoutsUseDedicatedPay && nonScoutTotalCount > 0
      ? nonScoutTotalCount
      : totalParticipants;

  const perPerson = players > 0 ? Math.floor(distributable / players) : 0;

  if (includedNamedCount === 0) {
    return {
      gross,
      repair,
      netAfterRepair,
      callerPct: safeCallerPct,
      callerSilver,
      activeScouts,
      scoutsTotalSilver,
      perScoutSilver,
      distributable,
      players,
      totalParticipants,
      includedNamedCount: 0,
      unnamedMembersCount: totalParticipants,
      perPerson,
      totalDeductions: repair + callerSilver + scoutsTotalSilver,
      fineDestination: params.fineDestination,
      totalPenaltiesSilver: 0,
      penaltiesToGuildBank: 0,
      penaltiesRedistributed: 0,
      participants: [],
    };
  }

  const callerBonusEach =
    callerSilver > 0 && namedCallers.length > 0
      ? Math.floor(callerSilver / namedCallers.length)
      : 0;
  const callerBonusRemainder =
    callerSilver > 0 && namedCallers.length > 0
      ? callerSilver - callerBonusEach * namedCallers.length
      : 0;

  let callerIdxSeen = 0;
  const preliminary: SplitParticipantPayout[] = includedRoster.map((row) => {
    let basePayout = perPerson;
    if (row.role === "scout" && scoutsUseDedicatedPay) {
      basePayout = perScoutSilver;
    } else if (row.role === "caller" && callerBonusEach > 0) {
      const extra = callerIdxSeen === 0 ? callerBonusRemainder : 0;
      callerIdxSeen += 1;
      basePayout = perPerson + callerBonusEach + extra;
    }

    let penaltySilver = 0;
    if (row.penaltyKind === "percent") {
      const pct = Math.min(100, Math.max(0, Number(row.penaltyValue) || 0));
      penaltySilver = Math.min(
        basePayout,
        Math.floor((basePayout * Math.round(pct * 100)) / 10_000),
      );
    } else if (row.penaltyKind === "fixed") {
      penaltySilver = Math.min(
        basePayout,
        Math.max(0, Math.trunc(row.penaltyValue || 0)),
      );
    }

    return {
      name: row.name,
      role: row.role,
      basePayout,
      penaltySilver,
      penaltyKind: penaltySilver > 0 ? row.penaltyKind : ("none" as PenaltyKind),
      penaltyValue: penaltySilver > 0 ? row.penaltyValue : 0,
      penaltyReason: row.penaltyReason.trim(),
      bonusSilver: 0,
      finalPayout: Math.max(0, basePayout - penaltySilver),
    };
  });

  const totalPenaltiesSilver = preliminary.reduce(
    (sum, p) => sum + p.penaltySilver,
    0,
  );

  let penaltiesToGuildBank = 0;
  let penaltiesRedistributed = 0;
  let unnamedBonusEach = 0;

  if (totalPenaltiesSilver > 0) {
    if (params.fineDestination === "redistribute") {
      const eligibleNamedIndices = preliminary
        .map((p, idx) => (p.penaltySilver === 0 ? idx : -1))
        .filter((idx) => idx >= 0);
      const totalEligible = eligibleNamedIndices.length + unnamedMembersCount;

      if (totalEligible > 0) {
        const bonusEach = Math.floor(totalPenaltiesSilver / totalEligible);
        let remainder = totalPenaltiesSilver - bonusEach * totalEligible;
        for (const idx of eligibleNamedIndices) {
          const extra = unnamedMembersCount === 0 && remainder > 0 ? 1 : 0;
          if (extra > 0) remainder -= 1;
          preliminary[idx].bonusSilver = bonusEach + extra;
          preliminary[idx].finalPayout += bonusEach + extra;
        }
        if (unnamedMembersCount > 0) {
          unnamedBonusEach = bonusEach;
        }
        penaltiesRedistributed =
          preliminary.reduce((sum, p) => sum + p.bonusSilver, 0) +
          unnamedBonusEach * unnamedMembersCount;
      } else {
        penaltiesToGuildBank = totalPenaltiesSilver;
      }
    } else {
      penaltiesToGuildBank = totalPenaltiesSilver;
    }
  }

  if (unnamedMembersCount > 0) {
    preliminary.push({
      name:
        unnamedMembersCount === 1
          ? isEs
            ? "1 miembro estándar"
            : "1 standard member"
          : isEs
            ? `Resto del grupo (×${unnamedMembersCount} · c/u)`
            : `Other members (×${unnamedMembersCount} · ea)`,
      role: "member",
      basePayout: perPerson,
      penaltySilver: 0,
      penaltyKind: "none",
      penaltyValue: 0,
      penaltyReason: "",
      bonusSilver: unnamedBonusEach,
      finalPayout: perPerson + unnamedBonusEach,
      isSummaryGroup: true,
      groupCount: unnamedMembersCount,
    });
  }

  return {
    gross,
    repair,
    netAfterRepair,
    callerPct: safeCallerPct,
    callerSilver,
    activeScouts,
    scoutsTotalSilver,
    perScoutSilver,
    distributable,
    players,
    totalParticipants,
    includedNamedCount,
    unnamedMembersCount,
    perPerson,
    totalDeductions:
      repair + callerSilver + scoutsTotalSilver + penaltiesToGuildBank,
    fineDestination: params.fineDestination,
    totalPenaltiesSilver,
    penaltiesToGuildBank,
    penaltiesRedistributed,
    participants: preliminary,
  };
}

export function formatParticipantAdjustment(
  p: SplitParticipantPayout,
  language: Language,
): string {
  const isEs = language === "es";
  if (p.penaltySilver > 0) {
    const amountPart =
      p.penaltyKind === "percent"
        ? `-${p.penaltyValue}% (-${formatSilver(p.penaltySilver, language)})`
        : `-${formatSilver(p.penaltySilver, language)}`;
    return p.penaltyReason ? `${amountPart} · ${p.penaltyReason}` : amountPart;
  }
  if (p.bonusSilver > 0) {
    return `+${formatSilver(p.bonusSilver, language)} ${isEs ? "(redist.)" : "(redist.)"}`;
  }
  return "—";
}

function padRight(label: string, width: number): string {
  return label.length >= width ? label : label + " ".repeat(width - label.length);
}

function padLeft(value: string, width: number): string {
  return value.length >= width ? value : " ".repeat(width - value.length) + value;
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
  const folio = data.folioId || generateFolioId(`${data.title}-${data.utcStamp}`);
  const srvLabel = data.server ? serverLabel(data.server, language) : null;
  const participants = data.participants ?? [];
  const totalDeductions =
    data.repair +
    data.callerSilver +
    data.scoutsTotalSilver +
    (data.penaltiesToGuildBank ?? 0);

  const silverUnit = isEs ? "plata" : "silver";
  const divider = "----------------------------------------------------------------";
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
    lines.push(`${padRight(isEs ? "Servidor" : "Server", labelW)}: ${srvLabel}`);
  }
  lines.push(
    `${padRight(isEs ? "Fecha UTC" : "UTC Date", labelW)}: ${data.utcStamp}   Folio: ${folio}`,
  );
  lines.push(divider);
  lines.push(
    row(isEs ? "Cofre bruto" : "Gross chest", formatSilver(data.gross, language)),
  );
  if (data.repair > 0) {
    lines.push(
      row(
        isEs ? "Reparaciones / banco" : "Repairs / bank",
        `-${formatSilver(data.repair, language)}`,
      ),
    );
  }
  if (data.callerSilver > 0) {
    lines.push(
      row(
        `Caller (${data.callerPct}%)`,
        `-${formatSilver(data.callerSilver, language)}`,
      ),
    );
  }
  if (data.activeScouts > 0 && data.scoutsTotalSilver > 0) {
    const eachLabel = isEs ? "c/u" : "ea";
    lines.push(
      row(
        `Scouts (${data.activeScouts})`,
        `-${formatSilver(data.scoutsTotalSilver, language)}`,
        `(${formatSilver(data.perScoutSilver, language)} ${eachLabel})`,
      ),
    );
  }
  if ((data.penaltiesToGuildBank ?? 0) > 0) {
    lines.push(
      row(
        isEs ? "Multas al banco" : "Fines to guild bank",
        `${formatSilver(data.penaltiesToGuildBank ?? 0, language)}`,
      ),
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
      isEs
        ? "DESGLOSE INDIVIDUAL DE PAGOS"
        : "INDIVIDUAL PAYOUT BREAKDOWN",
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
  const folio = data.folioId || generateFolioId(`${data.title}-${data.utcStamp}`);
  const srvLabel = data.server ? serverLabel(data.server, language) : null;
  const participants = data.participants ?? [];
  const totalDeductions =
    data.repair +
    data.callerSilver +
    data.scoutsTotalSilver +
    (data.penaltiesToGuildBank ?? 0);

  const silverUnit = isEs ? "plata" : "silver";
  interface DeductionLine {
    label: string;
    value: string;
    tone: "muted" | "amber" | "rose";
  }
  const deductionLines: DeductionLine[] = [];
  if (data.repair > 0) {
    deductionLines.push({
      label: isEs ? "Reparaciones / gastos del banco" : "Bank repairs / fees",
      value: `-${formatSilver(data.repair, language)} ${silverUnit}`,
      tone: "rose",
    });
  }
  if (data.callerSilver > 0) {
    deductionLines.push({
      label: `Caller (${data.callerPct}%)`,
      value: `-${formatSilver(data.callerSilver, language)} ${silverUnit}`,
      tone: "amber",
    });
  }
  if (data.activeScouts > 0 && data.scoutsTotalSilver > 0) {
    deductionLines.push({
      label: `Scouts (${data.activeScouts} · ${formatSilver(data.perScoutSilver, language)} ${isEs ? "c/u" : "ea"})`,
      value: `-${formatSilver(data.scoutsTotalSilver, language)} ${silverUnit}`,
      tone: "amber",
    });
  }
  if ((data.penaltiesToGuildBank ?? 0) > 0) {
    deductionLines.push({
      label: isEs ? "Multas retenidas al banco del gremio" : "Penalties to guild bank",
      value: `${formatSilver(data.penaltiesToGuildBank ?? 0, language)} ${silverUnit}`,
      tone: "rose",
    });
  }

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
  ctx.font =
    "600 12px 'Inter', ui-monospace, SFMono-Regular, Menlo, monospace";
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
    data.partyCap !== null ? `${data.players}/${data.partyCap}` : `${data.players}`;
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
            ? "gastos / roles / multas"
            : "fees / roles / fines"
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
    ctx.font =
      "700 19px 'Inter', system-ui, -apple-system, sans-serif";
    ctx.fillText(truncateText(ctx, m.value, colW - 28), colX + 16, y + 34);

    ctx.fillStyle = "#71717A";
    ctx.font = "500 11px 'Inter', system-ui, -apple-system, sans-serif";
    ctx.fillText(truncateText(ctx, m.sub, colW - 28), colX + 16, y + 62);
  });

  y += metricStripH;

  // DEDUCTIONS BREAKDOWN (only when deductions exist)
  if (deductionLines.length > 0) {
    y += 18;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = "#A1A1AA";
    ctx.font = "600 11px 'Inter', system-ui, -apple-system, sans-serif";
    ctx.fillText(
      isEs ? "DETALLE DE DEDUCCIONES" : "DEDUCTIONS BREAKDOWN",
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
      ctx.font =
        "600 12.5px 'Inter', system-ui, -apple-system, sans-serif";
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
    const colRoleX = innerX + Math.round(innerW * 0.30);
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
    ctx.fillText(isEs ? "Ajuste / Motivo" : "Adjustment / Reason", colAdjX, thMidY);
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
      ctx.font =
        "600 13px 'Inter', system-ui, -apple-system, sans-serif";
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
    ctx.fillText(
      truncateText(ctx, listText, innerW - 28),
      innerX + 14,
      y + 31,
    );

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
