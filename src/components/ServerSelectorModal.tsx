import { SERVER_ART } from "../lib/bannerCatalog";
import { useState, type CSSProperties } from "react";
import { useDismissLayer } from "../lib/shortcuts";
import { createPortal } from "react-dom";
import { Check, User, X } from "lucide-react";
import type { SavedPlayerProfile } from "../lib/savedProfiles";
import type {
  AlbionServer,
  Language,
  RegionPlayerSession,
} from "../types/endurance";

interface DiagonalServerSelectorProps {
  language: Language;
  activeServer: AlbionServer;
  regionSessions?: Record<string, RegionPlayerSession>;
  savedProfiles?: SavedPlayerProfile[];
  onboardingMode?: boolean;
  onSelectServer: (server: AlbionServer) => void;
  onClose?: () => void;
}

interface ServerSelectorModalProps {
  open: boolean;
  language: Language;
  activeServer: AlbionServer;
  regionSessions?: Record<string, RegionPlayerSession>;
  onSelectServer: (server: AlbionServer) => void;
  onClose: () => void;
}

interface ServerPanelMeta {
  id: AlbionServer;
  titleEs: string;
  titleEn: string;
  stripClass: string;
  labelClass: string;
}

const SERVER_PANELS: readonly ServerPanelMeta[] = [
  {
    id: "americas",
    titleEs: "América",
    titleEn: "Americas",
    stripClass: "server-strip-left",
    labelClass: "left-[3.6vw]",
  },
  {
    id: "europe",
    titleEs: "Europa",
    titleEn: "Europe",
    stripClass: "server-strip-center",
    labelClass: "left-[calc(var(--slant)+2.8vw)]",
  },
  {
    id: "asia",
    titleEs: "Asia",
    titleEn: "Asia",
    stripClass: "server-strip-right",
    labelClass: "left-[calc(var(--slant)+2.8vw)]",
  },
];

// Use the original pixels for both steps. Size by the safe rectangle before
// cropping horizontally, so tall strips never expose the lower corners.
// Wrap in an overflow-hidden safe-crop stage so GPU Ken Burns pan/zoom can
// never drift outside the calibrated logo-free safeHeight region.
export function ServerArtwork({ server, strip = false }: { server: AlbionServer; strip?: boolean }) {
  const { src, width, height, safeHeight, stripFocus, landscapeFocus } = SERVER_ART[server];
  return (
    <span aria-hidden="true" className="server-art-stage pointer-events-none absolute inset-0 overflow-hidden">
      <img
        src={src}
        width={width}
        height={height}
        alt=""
        draggable={false}
        loading="eager"
        decoding="sync"
        className="server-art absolute top-0 h-auto max-w-none"
        style={{
          "--safe-width": `${100 * width / safeHeight}cqh`,
          "--focus": strip ? stripFocus : landscapeFocus,
        } as CSSProperties}
      />
    </span>
  );
}

export function DiagonalServerSelector({
  language,
  activeServer,
  regionSessions = {},
  savedProfiles = [],
  onboardingMode = false,
  onSelectServer,
  onClose,
}: DiagonalServerSelectorProps) {
  const isEs = language === "es";
  const [hoveredServer, setHoveredServer] = useState<AlbionServer | null>(null);

  return (
    <div className="flex h-full w-full flex-col bg-canvas">
      {!onboardingMode && (
        <div className="endurance-swap flex items-center justify-between px-5 py-3.5 sm:px-7">
          <h2 className="text-[16px] font-semibold tracking-tight text-zinc-100">
            {isEs ? "Seleccionar servidor" : "Select region"}
          </h2>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-[12px]"
            >
              <span className="code-mono text-[11px] text-zinc-400">ESC</span>
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      )}

      <div
        role="group"
        aria-label={isEs ? "Elige tu servidor" : "Choose your server"}
        data-hovered={hoveredServer ?? ""}
        onPointerLeave={() => setHoveredServer(null)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setHoveredServer(null);
          }
        }}
        className="server-strips relative flex-1 overflow-hidden"
      >
        {SERVER_PANELS.map((panel) => {
          const isActive = !onboardingMode && activeServer === panel.id;
          const isHovered = hoveredServer === panel.id;
          const playerName =
            regionSessions[panel.id]?.player_name ||
            savedProfiles.find((profile) => profile.server === panel.id)?.playerName;

          return (
            <button
              key={panel.id}
              type="button"
              data-active-hover={isHovered ? "true" : undefined}
              onPointerEnter={() => setHoveredServer(panel.id)}
              onFocus={() => setHoveredServer(panel.id)}
              onClick={() => {
                onSelectServer(panel.id);
                if (!onboardingMode) onClose?.();
              }}
              aria-pressed={onboardingMode ? undefined : isActive}
              className={`server-strip overflow-hidden bg-canvas text-left focus:outline-none ${panel.stripClass}`}
            >
              <div className="server-strip-media pointer-events-none absolute inset-0 overflow-hidden">
                <ServerArtwork server={panel.id} strip />
              </div>
              <div
                aria-hidden
                className="pointer-events-none absolute inset-0 bg-linear-to-t from-canvas/90 via-canvas/30 via-22% to-transparent to-48%"
              />

              <div
                className={`server-strip-label pointer-events-none absolute bottom-[6vh] ${panel.labelClass} flex flex-col`}
              >
                <h3 className="flex items-center gap-2 text-[clamp(16px,3.4vw,46px)] leading-none font-semibold text-white drop-shadow-lg">
                  {isEs ? panel.titleEs : panel.titleEn}
                  {isActive && <Check size={24} />}
                </h3>
                <span className="mt-3 flex h-5 items-center gap-2 text-sm font-medium text-zinc-100 drop-shadow-md">
                  {playerName && (
                    <>
                      <User className="size-3.5 shrink-0 text-zinc-300" />
                      <span className="truncate">{playerName}</span>
                    </>
                  )}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function ServerSelectorModal({
  open,
  language,
  activeServer,
  regionSessions = {},
  onSelectServer,
  onClose,
}: ServerSelectorModalProps) {
  const isEs = language === "es";

  useDismissLayer(open, onClose);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex flex-col bg-canvas"
      role="dialog"
      aria-modal="true"
      aria-label={isEs ? "Seleccionar servidor" : "Select server"}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <DiagonalServerSelector
        language={language}
        activeServer={activeServer}
        regionSessions={regionSessions}
        onSelectServer={onSelectServer}
        onClose={onClose}
      />
    </div>,
    document.body,
  );
}
