import type { ActivityProfile, Language } from "../types/endurance";
import { getBannerSafeArea, resolveReceiptBanner } from "./bannerCatalog";
import {
    activityBanners,
    receiptSpec,
    type auditReceiptSpec,
    type ReceiptLayoutGeometry,
    type SplitReceiptData,
} from "./splitReceipt";
import { invokeRuntime } from "./tauri.ts";

export interface ReceiptPreview {
    png: string;
    layout: ReceiptLayoutGeometry;
}

export function previewReceipt(data: SplitReceiptData, language: Language) {
    return invokeRuntime<ReceiptPreview>("cmd_preview_receipt", { receipt: receiptSpec(data, language) });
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
    const folder = await exportReceipt(data, language, true);
    return new TextDecoder().decode(new Uint8Array(folder)) || "downloads";
}

export async function copyReceiptImage(data: SplitReceiptData, language: Language) {
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") return false;
    // Start the clipboard operation within the original gesture (WebKitGTK).
    const blob = exportReceipt(data, language, false).then(
        bytes => new Blob([new Uint8Array(bytes)], { type: "image/png" }),
    );
    try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        return true;
    } catch {
        // WebKit can reject permission before consuming the Blob promise.
        await blob.catch(() => undefined);
        return false;
    }
}
