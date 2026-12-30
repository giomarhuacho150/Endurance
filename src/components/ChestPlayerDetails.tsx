import { LootList } from "./LootList";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, Copy, Download, X } from "lucide-react";
import { itemSupportsQuality } from "../lib/albionItems";
import type { AuditCardData } from "../lib/auditCard";
import {
  playerSummary,
  resolveAuditIconId,
  type PlayerReview,
} from "../lib/chestReview";
import { formatSilver, qualityLabel, TEXT } from "../lib/i18n";
import type { AuditItemRecord, Language } from "../types/pandora";
import { AlbionItemIcon } from "./AlbionItemIcon";

export function itemName(item: { item_name: string; enchantment: number }) {
  const name = item.item_name.trim();
  return item.enchantment && !name.endsWith("." + item.enchantment)
    ? name + " ." + item.enchantment
    : name;
}

function itemSummary(item: AuditItemRecord, language: Language) {
  const es = language === "es";
  if (item.clearing_sweep && item.quantity_withdrawn > 0) {
    return TEXT[language].chestClearing + " ×" + (item.quantity_missing || item.quantity_withdrawn);
  }
  if (!item.quantity_looted && item.quantity_missing && item.quantity_withdrawn)
    return (es ? "Retirada neta" : "Net withdrawal") + " ×" + item.quantity_missing;
  return [
    item.quantity_looted && (es ? "Recogido" : "Picked up") + " ×" + item.quantity_looted,
    item.quantity_deposited && (es ? "Depositado" : "Deposited") + " ×" + item.quantity_deposited,
    item.quantity_withdrawn && (es ? "Retirado" : "Withdrawn") + " ×" + item.quantity_withdrawn,
    item.quantity_resolved && (es ? "Devuelto" : "Returned") + " ×" + item.quantity_resolved,
    item.quantity_lost_on_death && (es ? "Perdido al morir" : "Lost on death") + " ×" + item.quantity_lost_on_death,
    item.quantity_missing && (es ? "Pendiente" : "Missing") + " ×" + item.quantity_missing,
  ].filter(Boolean).join(" · ") || (es ? "Sin movimiento neto" : "No net change");
}

export function ChestPlayerDetails({
  row, language, context, status, tone, catalog, notice, onClose, onLoss, onShare,
}: {
  row: PlayerReview;
  language: Language;
  context: string;
  status: string;
  tone: string;
  catalog: Record<string, string>;
  notice: string;
  onClose: () => void;
  onLoss: (item: AuditItemRecord) => void;
  onShare: (card: AuditCardData, png: boolean) => Promise<string | boolean> | string | boolean | void;
}) {
  const es = language === "es";
  const dialog = useRef<HTMLDialogElement>(null);
  const shellRef = useRef<HTMLElement>(null);
  const backdropPress = useRef(false);
  const [pngState, setPngState] = useState<"idle" | "saving" | "saved">("idle");
  const [savedFolder, setSavedFolder] = useState<string>("downloads");
  const pngTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  const downloading = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (pngTimer.current) clearTimeout(pngTimer.current);
    };
  }, []);

  useEffect(() => {
    setPngState("idle");
    setSavedFolder("downloads");
    if (pngTimer.current) {
      clearTimeout(pngTimer.current);
      pngTimer.current = null;
    }
  }, [row.key]);

  async function handleDownloadPng() {
    if (downloading.current || pngState !== "idle") return;
    downloading.current = true;
    if (pngTimer.current) {
      clearTimeout(pngTimer.current);
      pngTimer.current = null;
    }
    setPngState("saving");
    try {
      const result = await onShare(card, true);
      if (!mounted.current) return;
      if (result) {
        setSavedFolder(typeof result === "string" ? result : "downloads");
        setPngState("saved");
        pngTimer.current = setTimeout(() => {
          if (mounted.current) setPngState("idle");
          pngTimer.current = null;
        }, 2500);
      } else {
        setPngState("idle");
      }
    } catch {
      if (mounted.current) setPngState("idle");
    } finally {
      downloading.current = false;
    }
  }

  const savedLabel =
    savedFolder === "desktop"
      ? es
        ? "Guardado en Escritorio"
        : "Saved to Desktop"
      : savedFolder === "home"
        ? es
          ? "Guardado en carpeta personal"
          : "Saved to Home"
        : es
          ? "Guardado en Descargas"
          : "Saved to Downloads";
  useLayoutEffect(() => {
    const modal = dialog.current!;
    const previous = document.activeElement;
    modal.showModal();
    shellRef.current?.focus({ preventScroll: true });
    return () => {
      modal.close();
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
    };
  }, []);

  const summary = playerSummary(row, es);
  const clearingLabel = TEXT[language].chestClearing;
  const items = [
    ...row.items.map(item => ({
      name: itemName(item),
      detail: itemSummary(item, language),
      id: resolveAuditIconId(item.item_id, item.item_name, item.enchantment, catalog),
      quality: item.quality ?? 0,
      missing: item.quantity_missing > 0 && !item.clearing_sweep,
      record: item,
    })),
    ...row.withdrawals.map(w => ({
      name: itemName(w),
      detail: (w.clearing_sweep ? clearingLabel : es ? "Retirada neta" : "Net withdrawal") +
        " ×" + w.net_withdrawn + (w.timestamp ? " · " + w.timestamp : ""),
      id: resolveAuditIconId(w.item_id, w.item_name, w.enchantment, catalog),
      quality: w.quality ?? 0,
      missing: !w.clearing_sweep,
      record: undefined,
    })),
  ].sort((a, b) => Number(b.missing) - Number(a.missing));
  const card: AuditCardData = {
    player: row.name, context, status, tone, summary,
    items: items.map(({ name, detail, quality, id }) => ({
      id, name, quality: quality || 1,
      detail: quality && (!id || itemSupportsQuality(id)) ? qualityLabel(quality, language) + " · " + detail : detail,
    })),
  };
  return (
    <dialog
      ref={dialog}
      data-chest-player=""
      aria-labelledby="audit-player-title"
      className="chest-player-dialog fixed inset-0 m-0 h-screen max-h-none w-screen max-w-none overflow-hidden border-0 bg-transparent p-4 sm:p-6 text-zinc-100 tabular-nums"
      onCancel={event => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onKeyDown={event => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) onClose();
      }}
      onMouseDown={event => {
        backdropPress.current = event.target === event.currentTarget;
        event.stopPropagation();
      }}
      onClick={event => {
        event.stopPropagation();
        const close = backdropPress.current && event.target === event.currentTarget;
        backdropPress.current = false;
        if (close) onClose();
      }}
    >
      <section
        ref={shellRef}
        tabIndex={-1}
        data-modal-shell=""
        className="chest-player-card mx-auto flex max-h-[min(calc(100vh-56px),720px)] w-full min-w-0 max-w-[660px] flex-col overflow-hidden rounded-2xl text-[13px] focus:outline-none"
      >
        <header className="flex shrink-0 items-start gap-4 border-b border-white/[0.10] bg-white/[0.025] px-6 py-4.5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 id="audit-player-title" className="font-display truncate text-[23px] font-semibold tracking-tight text-white sm:text-[25px]" title={row.name}>{row.name}</h2>
              <span className="shrink-0 text-[12.5px] font-semibold" style={{ color: tone }}>{status}</span>
            </div>
            <p className="mt-1 text-[13px] text-zinc-300">{summary}</p>
          </div>
          <button type="button" className="pandora-press pandora-sunlight-hover relative rounded-lg p-2 text-zinc-300 hover:text-white" onClick={onClose}
            aria-label={es ? "Cerrar detalle" : "Close details"}><X size={18} /></button>
        </header>
        <LootList language={language} items={items} className="min-h-0 flex-1 divide-y divide-white/[0.08] overflow-y-auto overscroll-contain px-6">
          {({ missing, record }, i) => {
            const item = card.items[i];
            return (
              <li key={i} className="flex items-center gap-4 py-4">
                <AlbionItemIcon
                  itemId={item.id}
                  alt={item.name}
                  quality={item.quality}
                  size={54}
                  className="shrink-0 border-0! bg-transparent!"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-[14px] font-semibold wrap-anywhere text-white">{item.name}</p>
                  <p className={"mt-1 text-[12.5px] leading-relaxed wrap-anywhere " + (missing ? "text-rose-200" : "text-zinc-300")}>{item.detail}</p>
                </div>
                {missing && record && record.quantity_looted > 0 && (
                  <div className="shrink-0 text-right">
                    {record.estimated_missing_value > 0 && (
                      <p className="mb-1.5 font-semibold text-white">{formatSilver(record.estimated_missing_value, language)} {es ? "plata" : "silver"}</p>
                    )}
                    <button type="button" className="wl-btn-secondary rounded-lg px-2.5 py-1.5 text-[11.5px]" onClick={() => onLoss(record)}>
                      {es ? "Marcar pérdida al morir" : "Mark lost on death"}
                    </button>
                  </div>
                )}
              </li>
            );
          }}
        </LootList>
        <footer className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-white/[0.12] bg-white/[0.02] px-5 py-3.5 text-xs font-medium text-slate-200 sm:px-6">
          <button
            type="button"
            aria-live="polite"
            disabled={pngState !== "idle"}
            onClick={() => void handleDownloadPng()}
            className={`pandora-press inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 font-semibold motion-safe:transition-colors disabled:opacity-60 ${
              pngState === "saved"
                ? "border-emerald-400/40 bg-emerald-500/18 text-emerald-200 shadow-[inset_0_1px_0_rgba(167,243,208,0.22)]"
                : "border-white/[0.12] bg-white/[0.06] text-slate-100 hover:border-white/[0.20] hover:bg-white/[0.11] hover:text-white"
            }`}
          >
            <span key={pngState} className="wl-animate-fade inline-flex items-center gap-2">
              {pngState === "saved" ? (
                <>
                  <Check size={15} className="pandora-swap shrink-0 text-emerald-300" />
                  {savedLabel}
                </>
              ) : (
                <>
                  <Download size={15} className="shrink-0" />
                  {pngState === "saving"
                    ? es
                      ? "Guardando…"
                      : "Saving…"
                    : es
                      ? "Descargar tarjeta PNG"
                      : "Download PNG card"}
                </>
              )}
            </span>
          </button>
          <button type="button" disabled={pngState === "saving"} onClick={() => void onShare(card, false)} className="flex items-center gap-2 py-1 hover:text-white">
            <Copy size={15} />{es ? "Copiar aviso Discord" : "Copy Discord notice"}
          </button>
          <span role="status" className="ml-auto text-zinc-300">{pngState === "saved" ? "" : notice}</span>
        </footer>
      </section>
    </dialog>
  );
}
