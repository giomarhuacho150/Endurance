import { useDismissLayer } from "../lib/shortcuts";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, RotateCcw, X } from "lucide-react";
import {
  ALBION_BARE_AVATARS,
  DEFAULT_AVATAR_FRAME,
  AVATAR_FRAMES,
  deterministicAlbionAvatar,
} from "../lib/avatar";
import { PlayerAvatar } from "./PlayerAvatar";
import type { AvatarFrameId, Language } from "../types/endurance";

interface AvatarPickerModalProps {
  open: boolean;
  language: Language;
  playerName: string;
  currentAvatar: string | null;
  currentFrame: AvatarFrameId;
  hasSelectedPortrait: boolean;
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
  hasSelectedPortrait,
  onSelectAvatar,
  onSelectFrame,
  onClose,
}: AvatarPickerModalProps) {
  const isEs = language === "es";
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) setErrorMsg(null);
  }, [open]);
  useDismissLayer(open, onClose);

  if (!open) return null;

  const activeSrc = currentAvatar && ALBION_BARE_AVATARS.includes(currentAvatar)
    ? currentAvatar
    : deterministicAlbionAvatar(playerName);

  async function save(change: () => Promise<void> | void) {
    setBusy(true);
    setErrorMsg(null);
    try {
      await change();
    } catch {
      setErrorMsg(
        isEs ? "No se pudo guardar el cambio." : "Could not save your changes.",
      );
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* Keep backdrop blur on a static sibling so hovering grid items never resamples it on WebKitGTK */}
      <div
        aria-hidden="true"
        className="endurance-modal-scrim pointer-events-none absolute inset-0"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isEs ? "Avatar y marco" : "Avatar & frame"}
        className="endurance-obsidian-shell relative z-10 isolate flex max-h-[90vh] w-full max-w-[800px] flex-col overflow-hidden rounded-2xl"
      >
        {/* Header with Live Combined Avatar + Official Albion Ring Preview */}
        <div className="flex items-center justify-between gap-4 border-b border-white/[0.09] bg-white/[0.03] px-5 py-4">
          <div className="flex items-center gap-4">
            <PlayerAvatar
              src={activeSrc}
              playerName={playerName}
              frame={currentFrame}
              size={64}
              className="[filter:none]!"
            />
            <div className="min-w-0">
              <h2 className="font-display truncate text-[18px] font-semibold tracking-tight text-white">
                {playerName}
              </h2>
              <p className="mt-0.5 text-[13px] text-zinc-300">
                {isEs
                  ? "Elige un retrato y un marco de Albion."
                  : "Choose an Albion portrait and frame."}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={isEs ? "Cerrar" : "Close"}
            className="flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-xl border border-white/[0.11] bg-white/[0.045] text-zinc-300 hover:border-white/[0.22] hover:bg-white/[0.09] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
          {/* Row 1 — Marco oficial de Albion */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[13.5px] font-semibold text-white">
                {isEs ? "Marco oficial de Albion" : "Official Albion frame"}
              </span>
            </div>

            <div className="grid grid-cols-4 gap-3 md:grid-cols-7">
              {AVATAR_FRAMES.map((frameItem) => {
                const selected = currentFrame === frameItem.id;
                const label = isEs ? frameItem.labelEs : frameItem.labelEn;
                return (
                  <button
                    key={frameItem.id}
                    type="button"
                    aria-pressed={selected}
                    disabled={busy}
                    onClick={() => void save(() => onSelectFrame(frameItem.id))}
                    className={`group relative flex flex-col items-center gap-2 overflow-hidden rounded-xl border px-2 py-2.5 ${
                      selected
                        ? "border-ice/55 bg-ice/[0.12] text-ice shadow-[inset_0_0_0_1px_rgba(244,244,247,0.32),inset_0_1px_0_rgba(255,255,255,0.16)]"
                        : "border-white/[0.09] bg-black/24 text-zinc-300 hover:border-ice/42 hover:text-white hover:shadow-[inset_0_0_0_1px_rgba(244,244,247,0.22),inset_0_1px_0_rgba(255,255,255,0.14)]"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/[0.06] to-transparent opacity-0 group-hover:opacity-100"
                    />
                    <PlayerAvatar
                      src={activeSrc}
                      playerName={playerName}
                      frame={frameItem.id}
                      size={60}
                      className="relative [filter:none]!"
                    />
                    <span className="relative w-full truncate text-center text-[11.5px] font-medium">
                      {label}
                    </span>
                    {selected && (
                      <span className="absolute top-1.5 right-1.5 flex h-4.5 w-4.5 items-center justify-center rounded-full border border-ice/50 bg-[#0d1f30]/95 text-ice shadow-sm">
                        <Check className="h-2.5 w-2.5 stroke-[3]" />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-4 border-t border-white/[0.08] pt-5">
            <h3 className="text-[13.5px] font-semibold text-white">
              {isEs ? "Retratos de Albion" : "Albion portraits"}
            </h3>
            <div className="grid grid-cols-4 gap-3 sm:grid-cols-6">
              {ALBION_BARE_AVATARS.map((avatarPath, idx) => {
                const selected = activeSrc === avatarPath;
                return (
                  <button
                    key={avatarPath}
                    type="button"
                    aria-pressed={selected}
                    disabled={busy}
                    onClick={() => void save(() => onSelectAvatar(avatarPath))}
                    title={`${isEs ? "Retrato" : "Portrait"} #${idx + 1}`}
                    className={`group relative flex aspect-square items-center justify-center overflow-hidden rounded-xl border p-2.5 ${
                      selected
                        ? "border-ice/55 bg-ice/[0.12] shadow-[inset_0_0_0_1px_rgba(244,244,247,0.32),inset_0_1px_0_rgba(255,255,255,0.16)]"
                        : "border-white/[0.09] bg-black/24 hover:border-ice/42 hover:shadow-[inset_0_0_0_1px_rgba(244,244,247,0.22),inset_0_1px_0_rgba(255,255,255,0.14)]"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/[0.06] to-transparent opacity-0 group-hover:opacity-100"
                    />
                    <PlayerAvatar
                      src={avatarPath}
                      frame="none"
                      alt={`${isEs ? "Retrato" : "Portrait"} ${idx + 1}`}
                      className="relative h-full w-full [filter:none]!"
                    />
                    {selected && (
                      <span className="absolute right-1.5 bottom-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-ice/50 bg-[#0d1f30]/95 text-ice shadow-sm">
                        <Check className="h-3 w-3 stroke-[2.75]" />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-xl border border-white/12 bg-black/28 px-3.5 py-2 text-[12.5px] text-zinc-200">
              {errorMsg}
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.09] bg-white/[0.03] px-5 py-3.5">
          <div>
            {(hasSelectedPortrait || currentFrame !== DEFAULT_AVATAR_FRAME) && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void save(() => onSelectAvatar(null))}
                className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[12.5px]"
              >
                <RotateCcw className="h-3.5 w-3.5 text-zinc-300" />
                <span>{isEs ? "Restaurar retrato y marco" : "Reset portrait and frame"}</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="endurance-press endurance-sunlight-active relative rounded-lg border border-ice/35 bg-ice/15 px-5 py-2 text-[13.5px] font-semibold text-ice hover:bg-ice/22"
          >
            {isEs ? "Listo" : "Done"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
