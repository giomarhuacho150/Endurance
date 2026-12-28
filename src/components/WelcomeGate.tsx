import { useDismissLayer } from "../lib/shortcuts";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Plus,
  RefreshCw,
  User,
  X,
} from "lucide-react";
import { PlayerAvatar } from "./PlayerAvatar";
import {
  DiagonalServerSelector,
  serverArtworkPath,
} from "./ServerSelectorModal";
import { resolvePlayerAvatar, resolvePlayerAvatarFrame } from "../lib/avatar";
import { serverLabel, TEXT } from "../lib/i18n";
import type { SavedPlayerProfile } from "../lib/savedProfiles";
import type { AlbionServer, AppConfig, Language } from "../types/pandora";

interface WelcomeGateProps {
  language: Language;
  config: AppConfig;
  activeServer: AlbionServer;
  initialStep?: "server" | "profiles";
  savedProfiles: SavedPlayerProfile[];
  verifying: boolean;
  onSelectServer: (server: AlbionServer) => void;
  onEnterSavedProfile: (profile: SavedPlayerProfile) => Promise<void> | void;
  onVerifyNewPlayer: (
    server: AlbionServer,
    nick: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  onRemoveSavedProfile: (profile: SavedPlayerProfile) => void;
}

// Reveal the name and portrait together, including the optional frame.
// A failed image must still leave the account selectable.
function ProfileIdentity({ children }: { children: ReactNode }) {
  const box = useRef<HTMLSpanElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let active = true;
    const portraits = Array.from(box.current!.querySelectorAll("img"));
    void Promise.allSettled(portraits.map((image) => image.decode())).then(
      () => {
        if (active) setReady(true);
      },
    );
    return () => {
      active = false;
    };
  }, []);
  return (
    <span className="relative flex w-full grow flex-col items-center">
      {!ready && (
        <span
          aria-hidden
          className="absolute top-0 grid size-[var(--portrait)] place-items-center"
        >
          <span className="size-2/3 rounded-full bg-canvas/80" />
        </span>
      )}
      <span
        ref={box}
        className={`flex w-full grow flex-col items-center ${ready ? "wl-animate-fade" : "opacity-0"}`}
      >
        {children}
      </span>
    </span>
  );
}

export function WelcomeGate({
  language,
  config,
  activeServer,
  initialStep = "server",
  savedProfiles,
  verifying,
  onSelectServer,
  onEnterSavedProfile,
  onVerifyNewPlayer,
  onRemoveSavedProfile,
}: WelcomeGateProps) {
  const t = TEXT[language];
  const isEs = language === "es";

  const [step, setStep] = useState<"server" | "profiles">(initialStep);
  const [selectedServer, setSelectedServer] =
    useState<AlbionServer>(activeServer);
  const [nick, setNick] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const serverProfiles = useMemo(
    () =>
      savedProfiles
        .filter((p) => p.server === selectedServer)
        .sort((a, b) => b.lastUsedAtMs - a.lastUsedAtMs),
    [savedProfiles, selectedServer],
  );

  const [addingAccount, setAddingAccount] = useState(false);

  useEffect(() => {
    setSelectedServer(activeServer);
  }, [activeServer]);

  useEffect(() => {
    setStep(initialStep);
  }, [initialStep]);

  useEffect(() => {
    if (step === "profiles") {
      setAddingAccount(false);
      setErrorMsg(null);
      setNick("");
    }
  }, [step, selectedServer, serverProfiles.length]);

  useDismissLayer(addingAccount && step === "profiles", () =>
    setAddingAccount(false),
  );

  function handleChooseServer(server: AlbionServer) {
    setSelectedServer(server);
    onSelectServer(server);
    setStep("profiles");
  }

  async function handleSubmitAddAccount(e: React.FormEvent) {
    e.preventDefault();
    const clean = nick.trim();
    if (!clean || verifying) return;
    setErrorMsg(null);

    const res = await onVerifyNewPlayer(selectedServer, clean);
    if (!res.ok) {
      setErrorMsg(
        res.error ||
          (isEs
            ? `No encontramos a "${clean}" en ${serverLabel(selectedServer, language)}.`
            : `We couldn't find "${clean}" on ${serverLabel(selectedServer, language)}.`),
      );
    } else {
      setNick("");
      setAddingAccount(false);
    }
  }

  // Step 1: Full-screen animated 3-diagonal-panel server selector (no ESC close)
  if (step === "server") {
    return (
      <div className="relative z-10 h-screen w-screen overflow-hidden bg-canvas">
        <DiagonalServerSelector
          language={language}
          activeServer={selectedServer}
          regionSessions={config.region_sessions ?? {}}
          savedProfiles={savedProfiles}
          onboardingMode
          onSelectServer={handleChooseServer}
        />
      </div>
    );
  }

  const activeArtwork = serverArtworkPath(selectedServer);

  return (
    <div className="relative isolate h-screen w-screen overflow-y-auto bg-canvas">
      <img
        key={activeArtwork}
        className="wl-animate-fade pointer-events-none fixed inset-0 -z-20 h-full w-full object-cover"
        src={activeArtwork}
        alt=""
      />
      <div
        aria-hidden
        className="pointer-events-none fixed inset-0 -z-10 bg-[radial-gradient(ellipse_at_center,#161B2666,#161B26D9),linear-gradient(transparent_35%,#161B2680)]"
      />
      <button
        type="button"
        disabled={verifying}
        className="absolute top-5 left-6 flex items-center gap-2 py-2 text-[13px] font-medium text-zinc-300 drop-shadow-md hover:text-white"
        onClick={() => setStep("server")}
      >
        <ArrowLeft size={16} />
        {isEs ? "Servidores" : "Servers"}
      </button>
      <main
        aria-label={serverLabel(selectedServer, language)}
        className="flex min-h-screen items-center justify-center px-6 py-20"
      >
        <div
          key={selectedServer}
          className="wl-animate-card flex w-full flex-wrap items-center justify-center gap-x-8 gap-y-12 [--portrait:clamp(184px,16vw,248px)]"
        >
          {serverProfiles.map((profile) => {
            return (
              <div key={profile.key} className="group relative w-[var(--portrait)]">
                <button
                  type="button"
                  disabled={verifying}
                  onClick={() => void onEnterSavedProfile(profile)}
                  className="profile-choice flex w-full flex-col items-center disabled:opacity-60"
                >
                  <ProfileIdentity>
                    <PlayerAvatar
                      alt=""
                      src={resolvePlayerAvatar(config, profile.playerName)}
                      frame={resolvePlayerAvatarFrame(config, profile.playerName)}
                      playerName={profile.playerName}
                      className="size-[var(--portrait)]"
                    />
                    <span className="font-display mt-4 w-full truncate text-2xl leading-8 font-semibold text-white drop-shadow-lg">
                      {profile.playerName}
                    </span>
                  </ProfileIdentity>
                </button>
                <button
                  type="button"
                  disabled={verifying}
                  onClick={() => onRemoveSavedProfile(profile)}
                  aria-label={
                    (isEs ? "Quitar " : "Remove ") + profile.playerName
                  }
                  className="pointer-events-none absolute top-0 right-0 rounded-full bg-canvas/80 p-2 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 hover:text-[#D9535F] focus-visible:pointer-events-auto focus-visible:opacity-100 motion-safe:transition-opacity motion-safe:duration-150 motion-safe:ease-[var(--wl-ease)]"
                >
                  <X size={15} />
                </button>
              </div>
            );
          })}
          {addingAccount ? (
            <form
              onSubmit={handleSubmitAddAccount}
              className="wl-animate-card relative flex min-h-[var(--portrait)] w-72 flex-col justify-center gap-4 rounded-xl border border-white/[0.16] bg-surface p-5"
            >
              <button
                type="button"
                aria-label={isEs ? "Cerrar" : "Close"}
                className="absolute top-3 right-3 p-1 text-zinc-400 hover:text-white"
                onClick={() => setAddingAccount(false)}
              >
                <X size={16} />
              </button>
              <h2 className="text-lg font-semibold">
                {isEs ? "Vincular personaje" : "Link character"}
              </h2>
              <label className="relative">
                <User
                  className="absolute top-1/2 left-3 -translate-y-1/2 text-zinc-500"
                  size={16}
                />
                <input
                  value={nick}
                  onChange={(e) => {
                    setNick(e.target.value);
                    setErrorMsg(null);
                  }}
                  placeholder={isEs ? "Nombre en Albion" : "Character name"}
                  aria-label={t.homeNickPlaceholder}
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  disabled={verifying}
                  className="wl-input w-full rounded-lg py-3 pr-2 pl-9"
                />
              </label>
              <button
                type="submit"
                disabled={verifying || !nick.trim()}
                className="wl-gold-action flex items-center justify-center gap-2 rounded-lg py-2.5 text-[13px]"
              >
                {verifying ? (
                  <RefreshCw size={16} className="animate-spin" />
                ) : (
                  <>
                    {t.homeStartBtn}
                    <ArrowRight size={16} />
                  </>
                )}
              </button>
              {errorMsg && (
                <div
                  role="alert"
                  className="wl-animate-fade flex items-start gap-2 text-xs text-zinc-300"
                >
                  <AlertCircle size={16} className="shrink-0 text-[#D9535F]" />
                  {errorMsg}
                </div>
              )}
            </form>
          ) : (
            <button
              type="button"
              disabled={verifying}
              onClick={() => {
                setAddingAccount(true);
                setErrorMsg(null);
              }}
              className="profile-choice flex w-[var(--portrait)] flex-col items-center text-zinc-300 hover:text-white"
            >
              <span className="grid size-[var(--portrait)] place-items-center">
                <span className="grid size-3/5 place-items-center rounded-full border border-white/30 bg-canvas/40">
                  <Plus strokeWidth={1.4} size={44} />
                </span>
              </span>
              <span className="mt-4 text-[15px] leading-8 font-medium drop-shadow-lg">
                {isEs ? "Añadir personaje" : "Add character"}
              </span>
            </button>
          )}
        </div>
      </main>
    </div>
  );
}
