import { formatUtcStamp } from "./clock.ts";
import type { ActivityProfile, Language } from "../types/endurance";
import { getBannerSafeArea, resolveReceiptBanner } from "./bannerCatalog";
import { activityLabel, formatSilver } from "./i18n.ts";
import {
    activityBanners,
    computeReceiptLayoutFromData,
    receiptSpec,
    type auditReceiptSpec,
    type ReceiptLayoutGeometry,
    type SplitReceiptData,
} from "./splitReceipt";
import { invokeRuntime } from "./tauri.ts";
import { isTauriRuntime } from "./webAdapter.ts";

export interface ReceiptPreview {
    png: string;
    layout: ReceiptLayoutGeometry;
}

export function previewReceipt(data: SplitReceiptData, language: Language) {
    return isTauriRuntime()
        ? invokeRuntime<ReceiptPreview>("cmd_preview_receipt", { receipt: receiptSpec(data, language) })
        : renderWebReceipt(data, language);
}

async function renderWebReceipt(data: SplitReceiptData, language: Language): Promise<ReceiptPreview> {
    const layout = computeReceiptLayoutFromData(data, language);
    const spec = receiptSpec(data, language);
    const canvas = document.createElement("canvas");
    const minBody = 235 + Math.ceil(spec.summary.length / 3) * 70 + 75;
    if (layout.bodyY < minBody) {
        layout.height += minBody - layout.bodyY;
        layout.bodyY = minBody;
    }
    if (!layout.rows) layout.height = layout.bodyY + 36;
    canvas.width = layout.width;
    canvas.height = layout.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas no disponible.");

    const art = resolveReceiptBanner(data.activity, activityBanners, data.background);
    try {
        const image = new Image();
        image.src = art.src;
        await image.decode();
        context.drawImage(image, 0, 0, layout.width, layout.height);
    } catch {
        context.fillStyle = "#16181f";
        context.fillRect(0, 0, layout.width, layout.height);
    }
    context.fillStyle = "rgba(10, 12, 18, 0.83)";
    context.fillRect(0, 0, layout.width, layout.height);
    context.fillStyle = "#d8dce5";
    context.fillRect(0, 0, layout.width, 8);

    const edge = layout.edge;
    const text = (
        value: string,
        x: number,
        y: number,
        font: string,
        color = "#f5f6fa",
        maxWidth = layout.width - edge * 2,
    ) => {
        context.font = font;
        context.fillStyle = color;
        context.textAlign = "left";
        context.fillText(value, x, y, maxWidth);
    };
    text("ENDURANCE", edge, 74, "700 22px 'Space Grotesk Variable', sans-serif", "#d8dce5");
    text(spec.title, edge, 142, "700 46px 'Space Grotesk Variable', sans-serif");
    text(
        [spec.context, spec.subtitle, spec.stamp, spec.folio].filter(Boolean).join(" · "),
        edge,
        190,
        "500 19px 'Plus Jakarta Sans Variable', sans-serif",
        "#d4d7df",
    );

    const summaryY = 235;
    const summaryCols = Math.min(3, Math.max(1, spec.summary.length));
    const summaryWidth = (layout.width - edge * 2 - 20 * (summaryCols - 1)) / summaryCols;
    spec.summary.forEach((entry, index) => {
        const x = edge + (index % summaryCols) * (summaryWidth + 20);
        const y = summaryY + Math.floor(index / summaryCols) * 70;
        context.fillStyle = "rgba(0, 0, 0, 0.28)";
        context.fillRect(x, y - 30, summaryWidth, 54);
        text(
            entry.label,
            x + 16,
            y - 7,
            "500 15px 'Plus Jakarta Sans Variable', sans-serif",
            "#c8cbd2",
            summaryWidth - 32,
        );
        text(
            formatSilver(entry.amount, language),
            x + 16,
            y + 14,
            "700 19px 'Space Grotesk Variable', sans-serif",
            entry.amount < 0 ? "#f0d1d1" : "#fff",
            summaryWidth - 32,
        );
    });

    const totalLabel = spec.deposit ? (language === "es" ? "Gremio" : "Guild") :
        (language === "es" ? "Total de pagos" : "Total payouts");
    text(
        `${totalLabel} · ${formatSilver(spec.total, language)} · ${activityLabel(data.activity, language)} · ${formatSilver(data.players, language)} ${language === "es" ? "jugadores" : "players"}`,
        edge,
        layout.bodyY - (layout.rows ? layout.rowHeight + 8 : 20),
        "600 20px 'Space Grotesk Variable', sans-serif",
        "#f2f3f7",
    );
    const ordered = [...spec.payouts].sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
    ordered.forEach((payout, index) => {
        const column = Math.floor(index / layout.rows);
        const row = index % layout.rows;
        const x = edge + column * (layout.columnWidth + layout.gap);
        const y = layout.bodyY + row * layout.rowHeight;
        if (row % 2 === 0) {
            context.fillStyle = "rgba(0, 0, 0, 0.17)";
            context.fillRect(x, y - layout.rowHeight + 9, layout.columnWidth, layout.rowHeight);
        }
        const amount = formatSilver(payout.amount, language);
        const badge = payout.badge ? ` · ${payout.badge}` : "";
        text(
            payout.name + badge,
            x + 12,
            y,
            "500 15px 'Plus Jakarta Sans Variable', sans-serif",
            payout.attention ? "#ffd9d9" : "#f5f6fa",
            layout.columnWidth - 132,
        );
        context.font = "700 15px 'Space Grotesk Variable', sans-serif";
        context.fillStyle = "#ffffff";
        context.textAlign = "right";
        context.fillText(amount, x + layout.columnWidth - 12, y, 118);
    });
    if (spec.pending) {
        text(spec.pending, edge, layout.height - 38, "600 16px 'Plus Jakarta Sans Variable', sans-serif", "#ffdddd");
    }
    text(
        "Endurance · " + formatUtcStamp(new Date()),
        edge,
        layout.height - 12,
        "500 13px 'Plus Jakarta Sans Variable', sans-serif",
        "#d4d7df",
    );
    const png = canvas.toDataURL("image/png").split(",", 2)[1];
    if (!png) throw new Error("No se pudo codificar el comprobante.");
    return { png, layout };
}

function exportReceipt(data: SplitReceiptData, language: Language, save: boolean) {
    const art = resolveReceiptBanner(data.activity, activityBanners, data.background);
    return exportPng(receiptSpec(data, language), art, save);
}

function exportPng(
    receipt: ReturnType<typeof receiptSpec> | ReturnType<typeof auditReceiptSpec>,
    art: ReturnType<typeof resolveReceiptBanner>,
    save: boolean,
) {
    return invokeRuntime<ArrayBuffer | number[]>("cmd_export_receipt", {
        receipt,
        art: { ...art, safe: getBannerSafeArea(art.src) },
        save,
    });
}

export async function downloadAuditPng(receipt: ReturnType<typeof auditReceiptSpec>, activity: ActivityProfile) {
    const folder = await exportPng(receipt, resolveReceiptBanner(activity, activityBanners), true);
    return new TextDecoder().decode(new Uint8Array(folder)) || "downloads";
}

export async function downloadReceiptPng(data: SplitReceiptData, language: Language) {
    if (!isTauriRuntime()) {
        const { png } = await renderWebReceipt(data, language);
        const binary = atob(png);
        const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
        const objectUrl = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
        const link = document.createElement("a");
        link.href = objectUrl;
        link.download = "endurance-comprobante.png";
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
        return true;
    }
    const folder = await exportReceipt(data, language, true);
    return new TextDecoder().decode(new Uint8Array(folder)) || "downloads";
}

export async function copyReceiptImage(data: SplitReceiptData, language: Language) {
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") return false;
    // Start the clipboard operation within the original gesture (WebKitGTK).
    const blob = isTauriRuntime()
        ? exportReceipt(data, language, false).then(bytes => new Blob([new Uint8Array(bytes)], { type: "image/png" }))
        : renderWebReceipt(data, language).then(({ png }) =>
            new Blob([Uint8Array.from(atob(png), char => char.charCodeAt(0))], { type: "image/png" }));
    try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        return true;
    } catch {
        // WebKit can reject permission before consuming the Blob promise.
        await blob.catch(() => undefined);
        return false;
    }
}
