import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, RotateCcw, Upload, X } from "lucide-react";
import {
  ALBION_AVATARS,
  deterministicAlbionAvatar,
  isBuiltinAlbionAvatar,
  processAvatarFile,
} from "../lib/avatar";
import { PlayerAvatar } from "./PlayerAvatar";
import type { Language } from "../types/pandora";

interface AvatarPickerModalProps {
  open: boolean;
  language: Language;
  playerName: string;
  currentAvatar: string | null;
  hasCustomSelection: boolean;
  onSelectAvatar: (avatarValue: string | null) => Promise<void> | void;
  onClose: () => void;
}

export function AvatarPickerModal({
  open,
  language,
  playerName,
  currentAvatar,
  hasCustomSelection,
  onSelectAvatar,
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
      onClose();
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
      onClose();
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
      onClose();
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
        aria-label={isEs ? "Elegir avatar" : "Choose avatar"}
        className="wl-modal-surface wl-animate-gate flex max-h-[88vh] w-full max-w-[680px] flex-col overflow-hidden rounded-xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-4 border-b border-white/[0.08] bg-[#0F141D] px-5 py-4">
          <div className="flex items-center gap-3.5">
            <PlayerAvatar
              src={activeSrc}
              playerName={playerName}
              size={44}
              className="rounded-lg border border-white/[0.12]"
            />
            <h2 className="text-[17px] font-semibold tracking-tight text-zinc-100">
              {isEs ? "Elegir avatar" : "Choose avatar"} · {playerName}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={isEs ? "Cerrar" : "Close"}
            className="flex h-8 w-8 items-center justify-center rounded-md border border-white/[0.08] bg-white/[0.04] text-zinc-400 transition-colors hover:bg-white/[0.1] hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Grid of 18 official Albion portraits */}
        <div className="flex-1 overflow-y-auto px-5 py-5">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-[12.5px] font-medium text-zinc-400">
              {isEs
                ? "Retratos de Albion (18)"
                : "Albion portraits (18)"}
            </span>
            {isCustomUpload && (
              <span className="rounded-md border border-white/[0.12] bg-white/[0.06] px-2 py-0.5 text-[11.5px] font-medium text-zinc-200">
                {isEs ? "Imagen personalizada" : "Custom upload"}
              </span>
            )}
          </div>

          <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-6">
            {ALBION_AVATARS.map((avatarPath, idx) => {
              const selected = activeSrc === avatarPath;
              return (
                <button
                  key={avatarPath}
                  type="button"
                  disabled={busy}
                  onClick={() => void handlePickBuiltin(avatarPath)}
                  title={`${isEs ? "Retrato" : "Portrait"} #${idx + 1}`}
                  className={`group relative aspect-square overflow-hidden rounded-lg border transition-all duration-150 ${
                    selected
                      ? "border-zinc-100 ring-1 ring-white/50"
                      : "border-white/[0.08] hover:border-white/30"
                  }`}
                >
                  <PlayerAvatar
                    src={avatarPath}
                    alt={`Albion Avatar ${idx + 1}`}
                    className="h-full w-full transition-transform duration-200 group-hover:scale-105"
                  />
                  {selected && (
                    <span className="absolute right-1.5 bottom-1.5 flex h-5 w-5 items-center justify-center rounded bg-zinc-100 text-zinc-950 shadow">
                      <Check className="h-3.5 w-3.5 stroke-[2.75]" />
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {errorMsg && (
            <div className="mt-4 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3.5 py-2 text-[12.5px] text-rose-300">
              {errorMsg}
            </div>
          )}
        </div>

        {/* Footer actions: Upload custom image + Reset default */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] bg-[#0F141D] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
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
              className="wl-btn-primary inline-flex items-center gap-2 rounded-md px-3.5 py-2 text-[13px]"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>
                {isEs ? "Subir imagen propia" : "Upload custom image"}
              </span>
            </button>

            {hasCustomSelection && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleResetDefault()}
                className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-[13px]"
              >
                <RotateCcw className="h-3.5 w-3.5 text-zinc-400" />
                <span>{isEs ? "Restaurar retrato" : "Reset portrait"}</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="wl-btn-secondary rounded-md px-3.5 py-2 text-[13px]"
          >
            {isEs ? "Cerrar" : "Close"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
