import { activityLabel, formatSilver } from "./i18n";
import type { ActivityProfile, Language } from "../types/pandora";

export interface ReceiptMissingPlayer {
  playerName: string;
  missingCount: number;
  missingSilver: number;
}

export interface SplitReceiptData {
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
}

function padRight(label: string, width: number): string {
  return label.length >= width ? label : label + " ".repeat(width - label.length);
}

function padLeft(value: string, width: number): string {
  return value.length >= width ? value : " ".repeat(width - value.length) + value;
}

/**
 * Generates a clean, tabular plain-text + codeblock summary with ZERO emojis,
 * ready to paste directly into a guild `#transparencia` Discord channel.
 */
export function formatReceiptDiscordText(
  data: SplitReceiptData,
  language: Language,
): string {
  const isEs = language === "es";
  const actLabel = activityLabel(data.activity, language);
  const displayTitle = data.title.trim() || actLabel;
  const partyDisplay =
    data.partyCap !== null
      ? `${data.players}/${data.partyCap}`
      : `${data.players}`;
  const divider = "----------------------------------------------------";
  const labelW = 20;
  const valW = 16;

  const row = (label: string, amountText: string, extra = "") =>
    `${padRight(label, labelW)}: ${padLeft(amountText, valW)} silver${extra ? `  ${extra}` : ""}`;

  const lines: string[] = [];
  lines.push(
    isEs
      ? `**Pandora — Comprobante de reparto**`
      : `**Pandora — Loot Split Receipt**`,
  );
  lines.push("```text");
  lines.push(
    `${padRight(isEs ? "Actividad" : "Activity", labelW)}: ${displayTitle} (${actLabel})`,
  );
  lines.push(
    `${padRight(isEs ? "Fecha UTC" : "UTC Date", labelW)}: ${data.utcStamp}`,
  );
  lines.push(divider);
  lines.push(
    row(
      isEs ? "Valor bruto cofre" : "Gross chest value",
      formatSilver(data.gross, language),
    ),
  );
  if (data.repair > 0) {
    lines.push(
      row(
        isEs ? "Reparaciones" : "Repairs / fees",
        `-${formatSilver(data.repair, language)}`,
      ),
    );
    lines.push(
      row(
        isEs ? "Cofre neto" : "Net chest",
        formatSilver(data.netAfterRepair, language),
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
  lines.push(
    row(
      isEs ? "Neto a repartir" : "Net distributable",
      formatSilver(data.distributable, language),
    ),
  );
  lines.push(divider);
  lines.push(
    `${padRight(isEs ? "Participantes" : "Participants", labelW)}: ${partyDisplay} ${
      data.players === 1
        ? isEs
          ? "persona"
          : "person"
        : isEs
          ? "personas"
          : "people"
    }`,
  );
  lines.push(
    row(
      isEs ? "PAGO POR PERSONA" : "PAYOUT PER PERSON",
      formatSilver(data.perPerson, language),
    ),
  );

  if (data.missingPlayers.length > 0) {
    lines.push(divider);
    const missingText = data.missingPlayers
      .map((m) => `${m.playerName} (${m.missingCount})`)
      .join(", ");
    lines.push(
      `${isEs ? "Pendientes de devolver" : "Pending returns"}: ${missingText}`,
    );
  }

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

  // Outer matte shield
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

  // Inner P monogram
  ctx.fillStyle = "#F4F4F5";
  ctx.font = "700 16px Inter, system-ui, -apple-system, sans-serif";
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
 * Renders a crisp, retina-sharp (2x DPI) matte-black Comprobante de reparto
 * directly to an HTML5 Canvas2D — zero DOM-screenshot dependencies or CORS taint.
 */
export function renderReceiptToCanvas(
  data: SplitReceiptData,
  language: Language,
): HTMLCanvasElement {
  const isEs = language === "es";
  const actLabel = activityLabel(data.activity, language);
  const displayTitle = data.title.trim() || actLabel;
  const partyDisplay =
    data.partyCap !== null
      ? `${data.players}/${data.partyCap}`
      : `${data.players}`;
  const peopleWord =
    data.players === 1
      ? isEs
        ? "persona"
        : "person"
      : isEs
        ? "personas"
        : "people";

  interface LedgerRow {
    label: string;
    sub?: string;
    value: string;
    tone: "default" | "muted" | "amber" | "emerald" | "rose";
  }

  const rows: LedgerRow[] = [
    {
      label: isEs ? "Valor bruto del cofre" : "Gross chest value",
      value: `${formatSilver(data.gross, language)} silver`,
      tone: "default",
    },
  ];

  if (data.repair > 0) {
    rows.push({
      label: isEs ? "Reparaciones / deducciones" : "Repairs / deductions",
      value: `-${formatSilver(data.repair, language)} silver`,
      tone: "rose",
    });
    rows.push({
      label: isEs ? "Cofre neto" : "Net chest",
      value: `${formatSilver(data.netAfterRepair, language)} silver`,
      tone: "default",
    });
  }

  if (data.callerSilver > 0) {
    rows.push({
      label: `Caller (${data.callerPct}%)`,
      value: `-${formatSilver(data.callerSilver, language)} silver`,
      tone: "amber",
    });
  }

  if (data.activeScouts > 0 && data.scoutsTotalSilver > 0) {
    rows.push({
      label: `Scouts (${data.activeScouts})`,
      sub: `${formatSilver(data.perScoutSilver, language)} ${isEs ? "c/u" : "ea"}`,
      value: `-${formatSilver(data.scoutsTotalSilver, language)} silver`,
      tone: "amber",
    });
  }

  rows.push({
    label: isEs ? "Plata neta a repartir" : "Net distributable silver",
    sub: `${data.players} x ${formatSilver(data.perPerson, language)}`,
    value: `${formatSilver(data.distributable, language)} silver`,
    tone: "emerald",
  });

  const hasMissing = data.missingPlayers.length > 0;
  const logicalWidth = 680;
  const outerPad = 24;
  const cardPad = 28;
  const headerH = 92;
  const heroH = 128;
  const rowH = 44;
  const rowsSectionH = rows.length * rowH + 18;
  const missingH = hasMissing ? 62 : 0;
  const footerH = 48;

  const cardHeight =
    cardPad + headerH + 18 + heroH + 22 + rowsSectionH + (hasMissing ? missingH + 16 : 0) + footerH;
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

  // Receipt surface (#111113)
  const cardX = outerPad;
  const cardY = outerPad;
  const cardW = logicalWidth - outerPad * 2;
  drawRoundedRect(ctx, cardX, cardY, cardW, cardHeight, 14);
  ctx.fillStyle = "#111113";
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(255,255,255,0.10)";
  ctx.stroke();

  // Subtle top highlight hairline
  ctx.beginPath();
  ctx.moveTo(cardX + 14, cardY + 0.5);
  ctx.lineTo(cardX + cardW - 14, cardY + 0.5);
  ctx.strokeStyle = "rgba(255,255,255,0.16)";
  ctx.stroke();

  const innerX = cardX + cardPad;
  const innerW = cardW - cardPad * 2;
  let y = cardY + cardPad;

  // Header left: Brand eyebrow + Activity pill + UTC stamp + Title
  ctx.fillStyle = "#A1A1AA";
  ctx.font = "600 11px Inter, system-ui, -apple-system, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText(
    isEs ? "COMPROBANTE DE REPARTO" : "LOOT SPLIT RECEIPT",
    innerX,
    y,
  );

  // Header right: Pandora mark + wordmark
  drawPandoraShield(ctx, innerX + innerW - 92, y - 2, 26);
  ctx.fillStyle = "#F4F4F5";
  ctx.font = "700 14px Inter, system-ui, -apple-system, sans-serif";
  ctx.textAlign = "right";
  ctx.fillText("Pandora", innerX + innerW, y + 4);

  // Activity pill + UTC stamp
  const badgeY = y + 22;
  ctx.font = "600 11.5px Inter, system-ui, -apple-system, sans-serif";
  const badgeTextW = ctx.measureText(actLabel).width;
  const badgeW = badgeTextW + 16;
  drawRoundedRect(ctx, innerX, badgeY, badgeW, 22, 5);
  ctx.fillStyle = "#161619";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.12)";
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = "#E4E4E7";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(actLabel, innerX + 8, badgeY + 11.5);

  ctx.fillStyle = "#A1A1AA";
  ctx.font = "500 12px Inter, system-ui, -apple-system, sans-serif";
  ctx.fillText(data.utcStamp, innerX + badgeW + 10, badgeY + 11.5);

  // Title
  ctx.fillStyle = "#FFFFFF";
  ctx.font = "700 22px Inter, system-ui, -apple-system, sans-serif";
  ctx.textBaseline = "top";
  ctx.fillText(truncateText(ctx, displayTitle, innerW - 10), innerX, y + 54);

  // Divider under header
  y += headerH;
  ctx.beginPath();
  ctx.moveTo(innerX, y);
  ctx.lineTo(innerX + innerW, y);
  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  ctx.stroke();

  // Hero Payout Box (#161619)
  y += 18;
  drawRoundedRect(ctx, innerX, y, innerW, heroH, 10);
  ctx.fillStyle = "#161619";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.09)";
  ctx.stroke();

  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillStyle = "#A1A1AA";
  ctx.font = "500 12.5px Inter, system-ui, -apple-system, sans-serif";
  ctx.fillText(
    isEs ? "Pago por persona" : "Payout per person",
    innerX + innerW / 2,
    y + 18,
  );

  ctx.fillStyle = "#FCD34D";
  ctx.font = "700 42px Inter, system-ui, -apple-system, sans-serif";
  ctx.fillText(
    `${formatSilver(data.perPerson, language)}`,
    innerX + innerW / 2,
    y + 39,
  );

  ctx.fillStyle = "#D4D4D8";
  ctx.font = "500 13px Inter, system-ui, -apple-system, sans-serif";
  ctx.fillText(
    `${partyDisplay} ${peopleWord}  ·  silver`,
    innerX + innerW / 2,
    y + 92,
  );

  // Ledger breakdown rows
  y += heroH + 22;
  rows.forEach((entry, idx) => {
    const rowTop = y + idx * rowH;

    if (idx > 0) {
      ctx.beginPath();
      ctx.moveTo(innerX, rowTop);
      ctx.lineTo(innerX + innerW, rowTop);
      ctx.strokeStyle = "rgba(255,255,255,0.07)";
      ctx.stroke();
    }

    const midY = rowTop + rowH / 2;

    // Label (left)
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = entry.tone === "emerald" ? "#F4F4F5" : "#D4D4D8";
    ctx.font =
      entry.tone === "emerald"
        ? "600 14px Inter, system-ui, -apple-system, sans-serif"
        : "500 13.5px Inter, system-ui, -apple-system, sans-serif";
    ctx.fillText(entry.label, innerX + 2, midY);

    if (entry.sub) {
      const labelW = ctx.measureText(entry.label).width;
      ctx.fillStyle = "#71717A";
      ctx.font = "500 12px Inter, system-ui, -apple-system, sans-serif";
      ctx.fillText(`  ·  ${entry.sub}`, innerX + 2 + labelW, midY);
    }

    // Value (right, crisp monospace tabular alignment)
    ctx.textAlign = "right";
    ctx.font =
      entry.tone === "emerald"
        ? "700 15px 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace"
        : "600 14px 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle =
      entry.tone === "emerald"
        ? "#34D399"
        : entry.tone === "amber"
          ? "#FCD34D"
          : entry.tone === "rose"
            ? "#FCA5A5"
            : "#F4F4F5";
    ctx.fillText(entry.value, innerX + innerW - 2, midY);
  });

  y += rowsSectionH;

  // Missing returns banner (when applicable)
  if (hasMissing) {
    drawRoundedRect(ctx, innerX, y, innerW, missingH, 8);
    ctx.fillStyle = "rgba(248,113,113,0.10)";
    ctx.fill();
    ctx.strokeStyle = "rgba(248,113,113,0.32)";
    ctx.stroke();

    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = "#F87171";
    ctx.font = "600 12px Inter, system-ui, -apple-system, sans-serif";
    ctx.fillText(
      isEs ? "Pendientes de devolver al cofre" : "Pending item returns",
      innerX + 14,
      y + 12,
    );

    const listText = data.missingPlayers
      .map((m) => `${m.playerName} (${m.missingCount})`)
      .join("  ·  ");
    ctx.fillStyle = "#FCA5A5";
    ctx.font = "500 12.5px Inter, system-ui, -apple-system, sans-serif";
    ctx.fillText(
      truncateText(ctx, listText, innerW - 28),
      innerX + 14,
      y + 33,
    );

    y += missingH + 16;
  }

  // Footer
  ctx.beginPath();
  ctx.moveTo(innerX, y);
  ctx.lineTo(innerX + innerW, y);
  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  ctx.stroke();

  const footerMidY = y + footerH / 2 + 2;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#71717A";
  ctx.font = "500 11.5px Inter, system-ui, -apple-system, sans-serif";
  ctx.fillText(
    isEs
      ? "Generado con Pandora · Transparencia de gremio"
      : "Generated with Pandora · Guild transparency",
    innerX,
    footerMidY,
  );

  ctx.textAlign = "right";
  ctx.fillText(data.utcStamp, innerX + innerW, footerMidY);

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
  const filename = `pandora-comprobante-${slug}-${datePart}.png`;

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
