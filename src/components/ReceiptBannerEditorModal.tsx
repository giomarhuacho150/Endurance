import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, Image as ImageIcon, RotateCcw, X } from "lucide-react";
import { CardArt } from "./BannerArt";
import { SplitSummaryCard } from "./SplitReceiptPreview";
import {
  ALL_ALBION_BANNERS,
  CENTER_FRAME,
  defaultActivityFrame,
  type BannerFrame,
  type ReceiptBackgroundPref,
} from "../lib/bannerCatalog";
import {
  isBannerDecoded,
  isBannerFailed,
  markBannerDecoded,
  markBannerFailed,
  preloadBannerGallery,
  subscribeBannerGalleryState,
} from "../lib/profileShowcase";
import { activityBanners, type SplitReceiptData } from "../lib/splitReceipt";
import type { ActivityProfile, Language } from "../types/pandora";

interface ReceiptBannerEditorModalProps {
  open: boolean;
  language: Language;
  activity: ActivityProfile;
  data: SplitReceiptData | null;
  value?: ReceiptBackgroundPref | null;
  onSave: (next: ReceiptBackgroundPref) => void | Promise<void>;
  onClose: () => void;
}

export function ReceiptBannerEditorModal({
  open,
  language,
  activity,
  data,
  value,
  onSave,
  onClose,
}: ReceiptBannerEditorModalProps) {
  const isEs = language === "es";
  const dialogRef = useRef<HTMLDialogElement>(null);

  const submitting = useRef(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const initialCustom = Boolean(
    typeof value?.hasCustomBanner === "boolean"
      ? value.hasCustomBanner && value.bannerUrl
      : value?.bannerUrl,
  );
  const [hasCustomBanner, setHasCustomBanner] = useState<boolean>(initialCustom);
  const [bannerUrl, setBannerUrl] = useState<string | null>(
    initialCustom ? (value?.bannerUrl ?? null) : null,
  );
  const [frame, setFrame] = useState<BannerFrame>(
    initialCustom && value?.frame ? value.frame : defaultActivityFrame(activity),
  );
  const [, setGalleryTick] = useState(0);

  const defaultBanner = activityBanners[activity];
  const previewBanner = (hasCustomBanner && bannerUrl) || defaultBanner;
  const [renderedPreview, setRenderedPreview] = useState<string>(previewBanner);

  useLayoutEffect(() => {
    const modal = dialogRef.current;
    if (!modal) return;
    if (open && !modal.open) modal.showModal();
    return () => modal.close();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    preloadBannerGallery();
    setSaveError(false);
    const custom = Boolean(
      typeof value?.hasCustomBanner === "boolean"
        ? value.hasCustomBanner && value.bannerUrl
        : value?.bannerUrl,
    );
    setHasCustomBanner(custom);
    setBannerUrl(custom ? (value?.bannerUrl ?? null) : null);
    setFrame(custom && value?.frame ? value.frame : defaultActivityFrame(activity));
    setRenderedPreview((custom && value?.bannerUrl) || defaultBanner);
    return subscribeBannerGalleryState(() => {
      setGalleryTick((n) => n + 1);
    });
  }, [open, value, defaultBanner, activity]);

  useEffect(() => {
    if (!open) return;
    if (previewBanner === renderedPreview) return;
    if (isBannerDecoded(previewBanner) || typeof Image === "undefined") {
      setRenderedPreview(previewBanner);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.decoding = "async";
    const commit = () => {
      markBannerDecoded(previewBanner);
      if (!cancelled) setRenderedPreview(previewBanner);
    };
    img.onload = () => {
      if (typeof img.decode === "function") {
        img.decode().then(commit).catch(commit);
      } else {
        commit();
      }
    };
    img.onerror = () => {
      if (!cancelled) setRenderedPreview(previewBanner);
    };
    img.src = previewBanner;
    return () => {
      cancelled = true;
    };
  }, [open, previewBanner, renderedPreview]);

  if (!open) return null;

  const visibleGallery = ALL_ALBION_BANNERS.filter(
    (url) => !isBannerFailed(url),
  );

  function chooseBanner(url: string) {
    setBannerUrl(url);
    setHasCustomBanner(true);
    setFrame(CENTER_FRAME);
  }

  function handleUseDefault() {
    setBannerUrl(null);
    setHasCustomBanner(false);
    setFrame(defaultActivityFrame(activity));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting.current || previewBanner !== renderedPreview) return;
    submitting.current = true;
    setSaving(true);
    setSaveError(false);
    try {
      await onSave({
        bannerUrl: hasCustomBanner ? bannerUrl : null,
        frame,
        hasCustomBanner,
      });
      onClose();
    } catch {
      setSaveError(true);
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-modal="true"
      aria-label={isEs ? "Editar fondo del comprobante" : "Edit receipt background"}
      onCancel={(e) => {
        e.preventDefault();
        if (!saving) onClose();
      }}
      onMouseDown={(e) => {
        if (!saving && e.target === e.currentTarget) onClose();
      }}
      className="pandora-modal-dialog fixed inset-0 m-0 flex h-screen max-h-none w-screen max-w-none items-center justify-center border-0 bg-transparent p-5 text-zinc-100 tabular-nums"
    >
      <div
        aria-hidden="true"
        className="pandora-modal-scrim pointer-events-none fixed inset-0"
      />
      <div className="pandora-obsidian-shell relative z-10 flex max-h-[calc(100vh-40px)] w-[calc(100vw-48px)] max-w-[1040px] flex-col overflow-hidden rounded-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-white/[0.10] bg-white/[0.03] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <ImageIcon className="h-4 w-4 text-ice" />
            <h2 className="font-display text-lg font-semibold tracking-[-0.02em] text-white">
              {isEs ? "Editar fondo del comprobante" : "Edit receipt background"}
            </h2>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label={isEs ? "Cerrar" : "Close"}
            className="rounded-lg border border-white/[0.1] p-1.5 text-zinc-300 hover:bg-white/[0.08] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form
          onSubmit={handleSubmit}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <div className="grid h-[min(70vh,760px)] min-h-0 grid-cols-[42%_1fr] gap-5 px-5 py-4" inert={saving}>
            <div className="flex min-h-0 min-w-0 items-start justify-center overflow-y-auto">
              <SplitSummaryCard
                data={data}
                language={language}
                editor={{ src: renderedPreview, frame, onFrame: setFrame }}
              />
            </div>
            <div className="flex min-h-0 min-w-0 flex-col gap-4">
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[13px] font-medium text-zinc-200">
                    {isEs
                      ? "Arrastra la imagen para ajustar el encuadre"
                      : "Drag the image to adjust its framing"}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setFrame(CENTER_FRAME)}
                      className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px]"
                    >
                      <RotateCcw className="h-3.5 w-3.5 text-zinc-300" />
                      <span>{isEs ? "Centrar" : "Center"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleUseDefault}
                      className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px]"
                    >
                      <span>
                        {isEs
                          ? "Por defecto de la actividad"
                          : "Activity default"}
                      </span>
                    </button>
                  </div>
                </div>

                {/* Pan / Zoom Sliders */}
                <div className="grid gap-3 text-xs text-zinc-200">
                  <label className="flex items-center gap-3">
                    <span className="shrink-0">
                      {isEs ? "Posición X" : "Horizontal"}
                    </span>
                    <input
                      className="min-w-0 flex-1 accent-ice-sky"
                      type="range"
                      min="0"
                      max="100"
                      step="0.1"
                      value={frame.x}
                      onChange={(e) =>
                        setFrame({ ...frame, x: e.target.valueAsNumber })
                      }
                    />
                    <span className="w-9 text-right tabular-nums">
                      {Math.round(frame.x)}%
                    </span>
                  </label>
                  <label className="flex items-center gap-3">
                    <span className="shrink-0">
                      {isEs ? "Posición Y" : "Vertical"}
                    </span>
                    <input
                      className="min-w-0 flex-1 accent-ice-sky"
                      type="range"
                      min="0"
                      max="100"
                      step="0.1"
                      value={frame.y}
                      onChange={(e) =>
                        setFrame({ ...frame, y: e.target.valueAsNumber })
                      }
                    />
                    <span className="w-9 text-right tabular-nums">
                      {Math.round(frame.y)}%
                    </span>
                  </label>
                  <label className="flex items-center gap-3">
                    <span className="shrink-0">Zoom</span>
                    <input
                      className="min-w-0 flex-1 accent-ice-sky"
                      type="range"
                      min="1"
                      max="2.5"
                      step="0.01"
                      value={frame.zoom}
                      onChange={(e) =>
                        setFrame({ ...frame, zoom: e.target.valueAsNumber })
                      }
                    />
                    <span className="w-10 text-right tabular-nums">
                      {Math.round(frame.zoom * 100)}%
                    </span>
                  </label>
                </div>
              </div>

              {/* Full Curated Albion Wallpaper Gallery */}
              <div className="flex min-h-0 flex-col gap-2.5 border-t border-white/[0.08] pt-4">
                <div className="flex items-center justify-between text-[12.5px] font-medium text-zinc-300">
                  <span>
                    {isEs
                      ? "Fondos oficiales de Albion"
                      : "Official Albion backgrounds"}
                  </span>
                  <span className="text-zinc-400">
                    {visibleGallery.length} {isEs ? "fondos" : "wallpapers"}
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-2.5 overflow-y-auto p-1">
                  {visibleGallery.map((url, idx) => {
                    const isSelected = previewBanner === url;
                    const decoded = isBannerDecoded(url);
                    const label = isEs ? `Fondo ${idx + 1}` : `Wallpaper ${idx + 1}`;
                    return (
                      <button
                        key={url}
                        type="button"
                        onClick={() => !isSelected && chooseBanner(url)}
                        aria-label={label}
                        aria-pressed={isSelected}
                        title={label}
                        className={`group relative aspect-[5/2] overflow-hidden rounded-lg border-2 bg-surface ${
                          isSelected
                            ? "border-ice shadow-[0_0_0_1px_rgba(186,230,253,0.3)]"
                            : "border-white/[0.1] hover:border-white/[0.25]"
                        }`}
                      >
                        <CardArt
                          src={url}
                          onLoad={() => markBannerDecoded(url)}
                          onError={() => markBannerFailed(url)}
                          className={`wl-slide motion-safe:group-hover:[transform:scale(1.05)] ${
                            decoded ? "opacity-100" : "opacity-0"
                          }`}
                        />
                        <div
                          aria-hidden="true"
                          className="absolute inset-0 bg-gradient-to-t from-canvas/55 via-transparent to-transparent"
                        />
                        {isSelected && (
                          <span className="absolute right-1.5 bottom-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-ice text-slate-950 shadow">
                            <Check className="h-3 w-3 stroke-[3]" />
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* Footer */}
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-white/[0.1] px-5 py-3.5">
            {saveError && (
              <span role="alert" className="mr-auto text-sm text-rose-200">
                {isEs ? "No se pudo guardar el fondo." : "Could not save the background."}
              </span>
            )}
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="wl-btn-secondary rounded-md px-4 py-2 text-[13px]"
            >
              {isEs ? "Cancelar" : "Cancel"}
            </button>
            <button
              type="submit"
              disabled={saving || previewBanner !== renderedPreview}
              className="wl-btn-primary rounded-md px-4 py-2 text-[13px]"
            >
              {isEs ? "Guardar fondo" : "Save background"}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
