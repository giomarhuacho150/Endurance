import { invoke } from "@tauri-apps/api/core";
import { getBannerSafeArea, resolveReceiptBanner } from "./bannerCatalog";
import { activityBanners, type auditReceiptSpec, receiptSpec, type SplitReceiptData } from "./splitReceipt";
import type { ActivityProfile, Language } from "../types/pandora";

export interface ReceiptPreview {
  png: string;
  layout: {
    width: number;
    height: number;
    columns: number;
    rows: number;
    rowHeight: number;
    bodyY: number;
    edge: number;
    gap: number;
    columnWidth: number;
  };
}

export function previewReceipt(data: SplitReceiptData, language: Language) {
  return invoke<ReceiptPreview>("cmd_preview_receipt", { receipt: receiptSpec(data, language) });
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
  return invoke<ArrayBuffer | number[]>("cmd_export_receipt", {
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
  const blob = exportReceipt(data, language, false).then(bytes =>
    new Blob([new Uint8Array(bytes)], { type: "image/png" }));
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    return true;
  } catch {
    // WebKit can reject permission before consuming the Blob promise.
    await blob.catch(() => undefined);
    return false;
  }
}
