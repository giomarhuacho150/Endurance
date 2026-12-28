import { BannerArt, CardArt } from "./BannerArt";
import { useDismissLayer } from "../lib/shortcuts";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  AtSign,
  Check,
  Image as ImageIcon,
  MessageCircle,
  RotateCcw,
  Tv,
  Upload,
  X,
} from "lucide-react";
import { DEFAULT_PROFILE_BANNER, processBannerFile } from "../lib/avatar";
import {
  BUILTIN_PROFILE_BANNERS,
  CENTER_FRAME,
  isBannerDecoded,
  isBannerFailed,
  markBannerDecoded,
  markBannerFailed,
  preloadBannerGallery,
  subscribeBannerGalleryState,
  type PlayerShowcasePrefs,
} from "../lib/profileShowcase";
import type { Language } from "../types/pandora";

interface ProfileBannerEditorModalProps {
  heroRef: RefObject<HTMLElement | null>;
  open: boolean;
  language: Language;
  prefs: PlayerShowcasePrefs;
  onSave: (next: PlayerShowcasePrefs) => void;
  onClose: () => void;
}

export function ProfileBannerEditorModal({
  heroRef,
  open,
  language,
  prefs,
  onSave,
  onClose,
}: ProfileBannerEditorModalProps) {
  const isEs = language === "es";
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [bannerUrl, setBannerUrl] = useState<string | null>(prefs.bannerUrl);
  const [frame, setFrame] = useState(prefs.frame);
  const [hero, setHero] = useState({ width: 1280, height: 248, left: 28 });
  useLayoutEffect(() => {
    const node = heroRef.current;
    if (!node || !open) return;
    const observer = new ResizeObserver(() => {
      const avatar = node.querySelector("button[data-portrait]");
      setHero({
        width: node.clientWidth,
        height: node.clientHeight,
        left: avatar
          ? avatar.getBoundingClientRect().left -
            node.getBoundingClientRect().left
          : 28,
      });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [heroRef, open]);
  function chooseBanner(url: string | null) {
    setBannerUrl(url);
    setFrame(CENTER_FRAME);
  }
  const [discord, setDiscord] = useState(prefs.discord);
  const [twitch, setTwitch] = useState(prefs.twitch);
  const [social, setSocial] = useState(prefs.social);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [, setGalleryTick] = useState(0);
  const [renderedPreview, setRenderedPreview] = useState<string>(
    prefs.bannerUrl || DEFAULT_PROFILE_BANNER,
  );

  useEffect(() => {
    if (!open) return;
    preloadBannerGallery();
    setBannerUrl(prefs.bannerUrl);
    setFrame(prefs.frame);
    setRenderedPreview(prefs.bannerUrl || DEFAULT_PROFILE_BANNER);
    setDiscord(prefs.discord);
    setTwitch(prefs.twitch);
    setSocial(prefs.social);
    setErrorMsg(null);
    const unsub = subscribeBannerGalleryState(() => {
      setGalleryTick((n) => n + 1);
    });
    return unsub;
  }, [open, prefs]);
  useDismissLayer(open, onClose);

  const previewBanner = bannerUrl || DEFAULT_PROFILE_BANNER;

  useEffect(() => {
    if (!open) return;
    if (previewBanner === renderedPreview) return;
    if (
      previewBanner.startsWith("data:") ||
      isBannerDecoded(previewBanner) ||
      typeof Image === "undefined"
    ) {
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

  async function handleBannerUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setErrorMsg(null);
    try {
      const processed = await processBannerFile(file);
      chooseBanner(processed);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }

  function handleApply(e: React.FormEvent) {
    e.preventDefault();
    onSave({
      bannerUrl,
      frame,
      discord: discord.trim(),
      twitch: twitch.trim(),
      social: social.trim(),
    });
    onClose();
  }

  const visibleGallery = BUILTIN_PROFILE_BANNERS.filter(
    (url) => !isBannerFailed(url),
  );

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
        className="wl-modal-surface wl-animate-card flex max-h-[calc(100vh-40px)] w-full max-w-[1000px] flex-col overflow-hidden rounded-xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] bg-inset px-5 py-4">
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
            className="rounded-md border border-white/[0.08] p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form
          onSubmit={handleApply}
          className="flex flex-1 flex-col overflow-hidden"
        >
          <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {/* 1. Live Preview + Upload/Reset */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-zinc-200">
                  {isEs
                    ? "Arrastra la portada para ajustar el encuadre"
                    : "Drag the banner to adjust its framing"}
                </span>

                <div className="flex items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    className="hidden"
                    onChange={(e) => void handleBannerUpload(e)}
                  />
                  {bannerUrl && bannerUrl !== DEFAULT_PROFILE_BANNER && (
                    <button
                      type="button"
                      onClick={() => chooseBanner(null)}
                      className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px]"
                    >
                      <RotateCcw className="h-3.5 w-3.5 text-zinc-400" />
                      <span>{isEs ? "Restaurar" : "Reset"}</span>
                    </button>
                  )}
                </div>
              </div>

              <div
                className="relative w-full overflow-hidden rounded-lg bg-canvas"
                style={{ aspectRatio: hero.width / hero.height }}
              >
                <BannerArt
                  src={renderedPreview}
                  frame={frame}
                  onFrame={setFrame}
                />
                <div
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 grid aspect-square -translate-y-1/2 place-items-center rounded-full border border-dashed border-white/50 bg-black/40 text-xs font-medium text-white/80"
                  style={{
                    left: (hero.left / hero.width) * 100 + "%",
                    width: (210 / hero.width) * 100 + "%",
                  }}
                >
                  Avatar
                </div>
              </div>
              <div className="flex items-center gap-6 text-xs text-zinc-300">
                <label className="flex flex-1 items-center gap-3">
                  {isEs ? "Encuadre vertical" : "Vertical position"}
                  <input
                    className="min-w-0 flex-1 accent-zinc-100"
                    type="range"
                    min="0"
                    max="100"
                    step="0.1"
                    value={frame.y}
                    onChange={(e) =>
                      setFrame({ ...frame, y: e.target.valueAsNumber })
                    }
                  />
                  <span className="w-9 text-right">{Math.round(frame.y)}%</span>
                </label>
                <label className="flex flex-1 items-center gap-3">
                  Zoom
                  <input
                    className="min-w-0 flex-1 accent-zinc-100"
                    type="range"
                    min="1"
                    max="2.5"
                    step="0.01"
                    value={frame.zoom}
                    onChange={(e) =>
                      setFrame({ ...frame, zoom: e.target.valueAsNumber })
                    }
                  />
                  <span className="w-9 text-right">
                    {Math.round(frame.zoom * 100)}%
                  </span>
                </label>
                <button
                  type="button"
                  className="wl-btn-secondary flex items-center gap-2 rounded-md px-3 py-1.5"
                  onClick={() => setFrame(CENTER_FRAME)}
                >
                  <RotateCcw size={14} />
                  {isEs ? "Centrar" : "Center"}
                </button>
              </div>
            </div>

            {/* 2. Built-in HD Banner Gallery */}
            <div className="space-y-2.5 border-t border-white/[0.08] pt-4">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold text-zinc-200">
                  {isEs
                    ? `Galería de portadas (${visibleGallery.length})`
                    : `Banner gallery (${visibleGallery.length})`}
                </span>
                <span className="text-[11.5px] text-zinc-500">
                  {isEs
                    ? "Selecciona una portada"
                    : "Click any cover to preview"}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-3 [&>button]:aspect-[3/1] [@media(max-height:780px)]:[&>button]:aspect-[4/1]">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-[#D4B475]/60 bg-[#D4B475]/5 text-[#D4B475] hover:bg-[#D4B475]/10 focus-visible:outline-current"
                >
                  <Upload size={20} />
                  <span className="font-display text-base font-semibold">
                    {isEs ? "Pon tu fondo" : "Upload your background"}
                  </span>
                </button>
                {visibleGallery.map((url, idx) => {
                  const isSelected = previewBanner === url;
                  const decoded = isBannerDecoded(url);
                  const label =
                    url === DEFAULT_PROFILE_BANNER
                      ? isEs
                        ? "Predeterminada"
                        : "Default"
                      : `#${idx}`;
                  return (
                    <button
                      key={url}
                      type="button"
                      onClick={() =>
                        chooseBanner(
                          url === DEFAULT_PROFILE_BANNER ? null : url,
                        )
                      }
                      aria-label={label}
                      aria-pressed={isSelected}
                      title={label}
                      className={`group relative overflow-hidden rounded-lg border-2 bg-surface ${
                        isSelected
                          ? "border-[#D4B475]"
                          : "border-white/[0.08] hover:border-white/[0.14]"
                      }`}
                    >
                      <CardArt
                        src={url}
                        onLoad={() => markBannerDecoded(url)}
                        onError={() => markBannerFailed(url)}
                        className={`wl-slide motion-safe:group-hover:[transform:scale(1.05)] ${decoded ? "opacity-100" : "opacity-0"}`}
                      />
                      <div
                        aria-hidden="true"
                        className="absolute inset-0 bg-gradient-to-t from-canvas/60 via-transparent to-transparent"
                      />
                      {isSelected && (
                        <span className="absolute right-1.5 bottom-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-[#D4B475] text-zinc-950 shadow">
                          <Check className="h-3 w-3 stroke-[3]" />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3. Optional Contact Links */}
            <div className="space-y-3 border-t border-white/[0.08] pt-4">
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
          <div className="flex items-center justify-end gap-2 border-t border-white/[0.08] bg-inset px-5 py-3.5">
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
