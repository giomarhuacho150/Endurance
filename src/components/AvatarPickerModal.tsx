import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, RotateCcw, Upload, X } from "lucide-react";
import {
  ALBION_BARE_AVATARS,
  AVATAR_FRAMES,
  deterministicAlbionAvatar,
  isBuiltinAlbionAvatar,
  processAvatarFile,
} from "../lib/avatar";
import { PlayerAvatar } from "./PlayerAvatar";
import type { AvatarFrameId, Language } from "../types/pandora";

interface AvatarPickerModalProps {
  open: boolean;
  language: Language;
  playerName: string;
  currentAvatar: string | null;
  currentFrame: AvatarFrameId;
  hasCustomSelection: boolean;
  onSelectAvatar: (avatarValue: string | null) => Promise<void> | void;
  onSelectFrame: (frame: AvatarFrameId) => Promise<void> | void;
  onClose: () => void;
}

export function AvatarPickerModal({
  open,
  language,
  playerName,
  currentAvatar,
  currentFrame,
  hasCustomSelection,
  onSelectAvatar,
  onSelectFrame,
  onClose,
}: AvatarPickerModalProps) {
  const isEs = language === "es";
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const activeSrc = currentAvatar || deterministicAlbionAvatar(playerName);
  const isCustomUpload = Boolean(
    currentAvatar && !isBuiltinAlbionAvatar(currentAvatar),
  );

  async function handlePickBuiltin(path: string) {
    setBusy(true);
    setErrorMsg(null);
    try {
      await onSelectAvatar(path);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handlePickFrame(frame: AvatarFrameId) {
    setBusy(true);
    setErrorMsg(null);
    try {
      await onSelectFrame(frame);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleUploadFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const dataUrl = await processAvatarFile(file);
      await onSelectAvatar(dataUrl);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleResetDefault() {
    setBusy(true);
    setErrorMsg(null);
    try {
      await onSelectAvatar(null);
      if (currentFrame !== "none") {
        await onSelectFrame("none");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div
      className="wl-modal-backdrop wl-animate-fade fixed inset-0 z-50 flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isEs ? "Avatar y marco" : "Avatar & frame"}
        className="wl-modal-surface wl-animate-gate flex max-h-[90vh] w-full max-w-[740px] flex-col overflow-hidden rounded-xl"
      >
        {/* Header with Live Combined Avatar + Official Albion Ring Preview */}
        <div className="flex items-center justify-between gap-4 border-b border-white/[0.08] bg-[#0D0D10] px-5 py-4">
          <div className="flex items-center gap-4">
            <PlayerAvatar
              src={activeSrc}
              playerName={playerName}
              frame={currentFrame}
              size={64}
            />
            <div className="min-w-0">
              <h2 className="truncate text-[17px] font-semibold tracking-tight text-zinc-100">
                {playerName}
              </h2>
              <p className="mt-0.5 text-[12.5px] text-zinc-400">
                {isEs
                  ? "Combina un marco oficial de Albion con cualquier retrato o imagen propia."
                  : "Combine an official Albion frame with any portrait or custom photo."}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={isEs ? "Cerrar" : "Close"}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-white/[0.08] bg-white/[0.04] text-zinc-400 transition-colors hover:bg-white/[0.1] hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body: Row 1 (Official Albion PNG Frames) + Row 2 (Clean Bare Portraits + Upload) */}
        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
          {/* Row 1 — Marco oficial de Albion */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-semibold text-zinc-100">
                {isEs ? "Marco oficial de Albion" : "Official Albion frame"}
              </span>
              <span className="text-[11.5px] text-zinc-500">
                {isEs
                  ? "Se aplica sobre tu retrato o foto"
                  : "Applies over your portrait or photo"}
              </span>
            </div>

            <div className="grid grid-cols-4 gap-2.5 sm:grid-cols-7">
              {AVATAR_FRAMES.map((frameItem) => {
                const selected = currentFrame === frameItem.id;
                const label = isEs ? frameItem.labelEs : frameItem.labelEn;
                return (
                  <button
                    key={frameItem.id}
                    type="button"
                    disabled={busy}
                    onClick={() => void handlePickFrame(frameItem.id)}
                    className={`group relative flex flex-col items-center gap-2 rounded-xl border px-2 py-2.5 transition-all duration-150 ${
                      selected
                        ? "border-white/35 bg-white/[0.09] text-white"
                        : "border-white/[0.07] bg-[#0D0D10] text-zinc-400 hover:border-white/[0.2] hover:bg-[#161619] hover:text-zinc-100"
                    }`}
                  >
                    <PlayerAvatar
                      src={activeSrc}
                      playerName={playerName}
                      frame={frameItem.id}
                      size={60}
                      className="transition-transform duration-150 group-hover:scale-105"
                    />
                    <span className="w-full truncate text-center text-[11.5px] font-medium">
                      {label}
                    </span>
                    {selected && (
                      <span className="absolute top-1.5 right-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-zinc-100 text-zinc-950 shadow">
                        <Check className="h-2.5 w-2.5 stroke-[3]" />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Row 2 — Retrato (Clean Bare Albion Faces + Subir imagen propia) */}
          <div className="space-y-3 border-t border-white/[0.08] pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-zinc-100">
                {isEs ? "Retrato" : "Portrait"}
              </span>

              <div className="flex items-center gap-2">
                {isCustomUpload && (
                  <span className="rounded-md border border-white/[0.12] bg-white/[0.06] px-2 py-0.5 text-[11.5px] font-medium text-zinc-200">
                    {isEs ? "Imagen personalizada" : "Custom photo"}
                  </span>
                )}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => void handleUploadFile(e)}
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => fileInputRef.current?.click()}
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px]"
                >
                  <Upload className="h-3.5 w-3.5 text-zinc-300" />
                  <span>
                    {isEs ? "Subir imagen propia" : "Upload custom image"}
                  </span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-4 gap-2.5 sm:grid-cols-6">
              {ALBION_BARE_AVATARS.map((avatarPath, idx) => {
                const selected = activeSrc === avatarPath;
                return (
                  <button
                    key={avatarPath}
                    type="button"
                    disabled={busy}
                    onClick={() => void handlePickBuiltin(avatarPath)}
                    title={`${isEs ? "Retrato" : "Portrait"} #${idx + 1}`}
                    className={`group relative flex aspect-square items-center justify-center rounded-xl border p-2.5 transition-all duration-150 ${
                      selected
                        ? "border-white/35 bg-white/[0.09]"
                        : "border-white/[0.05] bg-[#0D0D10] hover:border-white/[0.16] hover:bg-[#161619]"
                    }`}
                  >
                    <PlayerAvatar
                      src={avatarPath}
                      frame="none"
                      alt={`Albion Portrait ${idx + 1}`}
                      className="h-full w-full transition-transform duration-200 group-hover:scale-105"
                    />
                    {selected && (
                      <span className="absolute right-1.5 bottom-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-zinc-100 text-zinc-950 shadow">
                        <Check className="h-3 w-3 stroke-[2.75]" />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-3.5 py-2 text-[12.5px] text-rose-300">
              {errorMsg}
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] bg-[#0D0D10] px-5 py-3.5">
          <div>
            {(hasCustomSelection || currentFrame !== "none") && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleResetDefault()}
                className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-[12.5px]"
              >
                <RotateCcw className="h-3.5 w-3.5 text-zinc-400" />
                <span>{isEs ? "Restaurar retrato" : "Reset portrait"}</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="wl-btn-primary rounded-md px-5 py-2 text-[13px]"
          >
            {isEs ? "Listo" : "Done"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
