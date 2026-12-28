import { useDismissLayer } from "../lib/shortcuts";
import { createPortal } from "react-dom";
import { Check, User, X } from "lucide-react";
import type { SavedPlayerProfile } from "../lib/savedProfiles";
import type {
  AlbionServer,
  Language,
  RegionPlayerSession,
} from "../types/pandora";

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
  artwork: string;
  clipClass: string;
  objectPosition: string;
}

const SERVER_PANELS: readonly ServerPanelMeta[] = [
  {
    id: "americas",
    titleEs: "América",
    titleEn: "Americas",
    artwork: "/assets/server-americas.jpg",
    clipClass: "riot-panel-left",
    objectPosition: "object-[38%_center]",
  },
  {
    id: "europe",
    titleEs: "Europa",
    titleEn: "Europe",
    artwork: "/assets/server-europe.jpg",
    clipClass: "riot-panel-center",
    objectPosition: "object-[50%_center]",
  },
  {
    id: "asia",
    titleEs: "Asia",
    titleEn: "Asia",
    artwork: "/assets/server-asia.jpg",
    clipClass: "riot-panel-right",
    objectPosition: "object-[46%_center]",
  },
];

export function serverArtworkPath(server: AlbionServer): string {
  return (
    SERVER_PANELS.find((p) => p.id === server)?.artwork ??
    "/assets/server-americas.jpg"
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

  return (
    <div className="wl-animate-fade flex h-full w-full flex-col bg-canvas">
      {!onboardingMode && (
        <div className="flex items-center justify-between px-5 py-3.5 sm:px-7">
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
        className="server-strips flex flex-1 overflow-hidden"
      >
        {SERVER_PANELS.map((panel) => {
          const isActive = !onboardingMode && activeServer === panel.id;
          const playerName = regionSessions[panel.id]?.player_name ||
            savedProfiles.find((profile) => profile.server === panel.id)?.playerName;

          return (
            <button
              key={panel.id}
              type="button"
              onClick={() => {
                onSelectServer(panel.id);
                if (!onboardingMode) onClose?.();
              }}
              aria-pressed={onboardingMode ? undefined : isActive}
              className={`server-strip relative overflow-hidden bg-canvas text-left focus:outline-none ${panel.clipClass}`}
            >
              <img
                src={panel.artwork}
                alt=""
                draggable={false}
                className={`absolute inset-0 h-full w-full object-cover ${panel.objectPosition}`}
              />
              <div
                aria-hidden
                className="pointer-events-none absolute inset-0 bg-linear-to-t from-canvas/95 via-canvas/40 via-25% to-transparent to-55%"
              />

              <div className="relative flex h-full flex-col justify-end px-[4vw] pb-[6vh]">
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
      className="fixed inset-0 z-50 flex flex-col bg-canvas/95 backdrop-blur-md"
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
