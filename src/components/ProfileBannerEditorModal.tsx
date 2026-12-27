import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AtSign,
  Image as ImageIcon,
  MessageCircle,
  RotateCcw,
  Tv,
  Upload,
  X,
} from "lucide-react";
import { DEFAULT_PROFILE_BANNER, processBannerFile } from "../lib/avatar";
import type { PlayerShowcasePrefs } from "../lib/profileShowcase";
import type { Language } from "../types/pandora";

interface ProfileBannerEditorModalProps {
  open: boolean;
  language: Language;
  prefs: PlayerShowcasePrefs;
  onSave: (next: PlayerShowcasePrefs) => void;
  onClose: () => void;
}

export function ProfileBannerEditorModal({
  open,
  language,
  prefs,
  onSave,
  onClose,
}: ProfileBannerEditorModalProps) {
  const isEs = language === "es";
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [bannerUrl, setBannerUrl] = useState<string | null>(prefs.bannerUrl);
  const [discord, setDiscord] = useState(prefs.discord);
  const [twitch, setTwitch] = useState(prefs.twitch);
  const [social, setSocial] = useState(prefs.social);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setBannerUrl(prefs.bannerUrl);
    setDiscord(prefs.discord);
    setTwitch(prefs.twitch);
    setSocial(prefs.social);
    setErrorMsg(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, prefs, onClose]);

  if (!open) return null;

  async function handleBannerUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setErrorMsg(null);
    try {
      const processed = await processBannerFile(file);
      setBannerUrl(processed);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }

  function handleApply(e: React.FormEvent) {
    e.preventDefault();
    onSave({
      bannerUrl,
      discord: discord.trim(),
      twitch: twitch.trim(),
      social: social.trim(),
    });
    onClose();
  }

  const previewBanner = bannerUrl || DEFAULT_PROFILE_BANNER;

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
        aria-label={isEs ? "Editar portada" : "Edit profile banner"}
        className="wl-modal-surface wl-animate-gate flex max-h-[90vh] w-full max-w-[600px] flex-col overflow-hidden rounded-xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] bg-[#0F141D] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <ImageIcon className="h-4 w-4 text-zinc-400" />
            <h2 className="text-[16px] font-semibold tracking-tight text-zinc-100">
              {isEs ? "Editar portada" : "Edit profile banner"}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={isEs ? "Cerrar" : "Close"}
            className="rounded-md border border-white/[0.08] p-1.5 text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleApply} className="flex flex-1 flex-col overflow-hidden">
          <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
            {/* 1. Custom Banner Image / GIF */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-zinc-200">
                  {isEs
                    ? "Imagen de portada (PNG, JPG, WebP o GIF)"
                    : "Banner image (PNG, JPG, WebP, or GIF)"}
                </span>

                <div className="flex items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    className="hidden"
                    onChange={(e) => void handleBannerUpload(e)}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="wl-btn-primary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px]"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>{isEs ? "Subir imagen" : "Upload image"}</span>
                  </button>
                  {bannerUrl && (
                    <button
                      type="button"
                      onClick={() => setBannerUrl(null)}
                      className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px]"
                    >
                      <RotateCcw className="h-3.5 w-3.5 text-zinc-400" />
                      <span>{isEs ? "Restaurar" : "Reset"}</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="relative h-[142px] w-full overflow-hidden rounded-lg border border-white/[0.08] bg-[#0B0E14]">
                <img
                  src={previewBanner}
                  alt="Banner preview"
                  className="h-full w-full object-cover object-center"
                />
                <div
                  aria-hidden="true"
                  className="absolute inset-0 bg-gradient-to-r from-[#0B0E14]/90 via-[#0B0E14]/45 to-[#0B0E14]/82"
                />
              </div>
            </div>

            {/* 2. Optional Contact Links */}
            <div className="space-y-3 border-t border-white/[0.08] pt-5">
              <div>
                <div className="text-[13px] font-semibold text-zinc-200">
                  {isEs
                    ? "Enlaces de contacto (opcional)"
                    : "Contact links (optional)"}
                </div>
                <p className="mt-0.5 text-[12px] text-zinc-500">
                  {isEs
                    ? "Se muestran discretamente junto a tu gremio en el perfil."
                    : "Displayed subtly next to your guild on your profile banner."}
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-zinc-400">
                    <MessageCircle className="h-3.5 w-3.5 text-zinc-500" />
                    <span>Discord</span>
                  </label>
                  <input
                    value={discord}
                    onChange={(e) => setDiscord(e.target.value)}
                    placeholder="usuario"
                    spellCheck={false}
                    className="wl-input w-full rounded-lg px-3 py-2 text-[13px]"
                  />
                </div>

                <div>
                  <label className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-zinc-400">
                    <Tv className="h-3.5 w-3.5 text-zinc-500" />
                    <span>Twitch</span>
                  </label>
                  <input
                    value={twitch}
                    onChange={(e) => setTwitch(e.target.value)}
                    placeholder="canal"
                    spellCheck={false}
                    className="wl-input w-full rounded-lg px-3 py-2 text-[13px]"
                  />
                </div>

                <div>
                  <label className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-zinc-400">
                    <AtSign className="h-3.5 w-3.5 text-zinc-500" />
                    <span>{isEs ? "Red social" : "Social"}</span>
                  </label>
                  <input
                    value={social}
                    onChange={(e) => setSocial(e.target.value)}
                    placeholder="@handle"
                    spellCheck={false}
                    className="wl-input w-full rounded-lg px-3 py-2 text-[13px]"
                  />
                </div>
              </div>
            </div>

            {errorMsg && (
              <div className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-3.5 py-2 text-[12.5px] text-rose-300">
                {errorMsg}
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-end gap-2 border-t border-white/[0.08] bg-[#0F141D] px-5 py-3.5">
            <button
              type="button"
              onClick={onClose}
              className="wl-btn-secondary rounded-md px-4 py-2 text-[13px]"
            >
              {isEs ? "Cancelar" : "Cancel"}
            </button>
            <button
              type="submit"
              className="wl-btn-primary rounded-md px-4 py-2 text-[13px]"
            >
              {isEs ? "Guardar portada" : "Save banner"}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
