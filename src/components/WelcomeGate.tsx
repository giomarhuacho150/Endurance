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
  ServerArtwork,
} from "./ServerSelectorModal";
import { resolvePlayerAvatar, resolvePlayerAvatarFrame } from "../lib/avatar";
import { serverLabel, TEXT } from "../lib/i18n";
import type { SavedPlayerProfile } from "../lib/savedProfiles";
import type { AlbionServer, AppConfig, Language } from "../types/endurance";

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

  return (
    <div className="relative isolate h-screen w-screen overflow-y-auto bg-canvas">
      <div className="server-landscape pointer-events-none fixed inset-0 -z-20 overflow-hidden">
        <ServerArtwork server={selectedServer} />
      </div>
      <div
        aria-hidden
        className="pointer-events-none fixed inset-0 -z-10 bg-[radial-gradient(ellipse_at_center,#10162370,#10162335),linear-gradient(transparent_48%,#10162366)]"
      />
      <button
        type="button"
        disabled={verifying}
        className="endurance-press absolute top-5 left-6 flex items-center gap-2 rounded-full bg-canvas/45 px-3 py-2 text-[13px] font-medium text-white hover:bg-canvas/60"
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
                  className="pointer-events-none absolute top-0 right-0 rounded-full bg-canvas/80 p-2 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 hover:text-crimson focus-visible:pointer-events-auto focus-visible:opacity-100 motion-safe:transition-opacity motion-safe:duration-150 motion-safe:ease-[var(--wl-ease)]"
                >
                  <X size={15} />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            disabled={verifying}
            onClick={() => {
              setAddingAccount(true);
              setErrorMsg(null);
            }}
            className="profile-choice group flex w-[var(--portrait)] flex-col items-center text-zinc-200 hover:text-white focus:outline-none"
          >
            <span className="grid size-[var(--portrait)] place-items-center">
              <span className="relative grid size-[78%] place-items-center rounded-full border border-white/25 bg-[radial-gradient(circle_at_35%_22%,rgba(255,255,255,0.17),rgba(18,24,38,0.36)_70%)] text-white/85 shadow-[inset_0_1px_0_rgba(255,255,255,0.32),0_12px_32px_rgba(6,10,18,0.44)] motion-safe:transition-[border-color,box-shadow,color] motion-safe:duration-300 group-hover:border-ice/65 group-hover:text-white group-hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.44),0_0_0_4px_rgba(244,244,247,0.14),0_16px_38px_rgba(6,10,18,0.52)] group-focus-visible:border-ice/65 group-focus-visible:shadow-[inset_0_1px_0_rgba(255,255,255,0.44),0_0_0_4px_rgba(244,244,247,0.20),0_16px_38px_rgba(6,10,18,0.52)]">
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-2.5 rounded-full border border-white/[0.11] motion-safe:transition-colors motion-safe:duration-300 group-hover:border-ice/35"
                />
                <Plus strokeWidth={1.5} size={42} />
              </span>
            </span>
            <span className="font-display mt-4 text-[17px] leading-8 font-medium tracking-[-0.01em] drop-shadow-lg">
              {isEs ? "Añadir personaje" : "Add character"}
            </span>
          </button>
        </div>
      </main>

      {addingAccount && (
        <div
          className="fixed inset-0 z-30 flex items-center justify-center p-5"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !verifying) {
              setAddingAccount(false);
            }
          }}
        >
          <div
            aria-hidden="true"
            className="endurance-modal-scrim pointer-events-none absolute inset-0"
          />
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="link-character-title"
            onSubmit={handleSubmitAddAccount}
            className="endurance-obsidian-shell relative z-10 flex w-full max-w-[440px] flex-col gap-5 overflow-hidden rounded-2xl p-6 text-white sm:p-7"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <span className="block text-[12px] font-semibold tracking-[0.03em] text-zinc-300">
                  {serverLabel(selectedServer, language)}
                </span>
                <h2
                  id="link-character-title"
                  className="font-display text-[24px] leading-tight font-semibold tracking-[-0.025em] text-white"
                >
                  {isEs ? "Vincular personaje" : "Link character"}
                </h2>
              </div>

              <button
                type="button"
                disabled={verifying}
                aria-label={isEs ? "Cerrar" : "Close"}
                className="endurance-press -mt-0.5 -mr-1 flex size-8 items-center justify-center rounded-lg text-zinc-300 hover:bg-white/[0.08] hover:text-white disabled:opacity-40"
                onClick={() => setAddingAccount(false)}
              >
                <X size={16} />
              </button>
            </div>

            <label className="group relative block">
              <User
                className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-zinc-300 group-focus-within:text-ice"
                size={18}
              />
              <input
                value={nick}
                onChange={(e) => {
                  setNick(e.target.value);
                  setErrorMsg(null);
                }}
                placeholder={isEs ? "Nombre exacto en Albion" : "Exact character name"}
                aria-label={t.homeNickPlaceholder}
                autoFocus
                autoComplete="off"
                spellCheck={false}
                disabled={verifying}
                className="h-[50px] w-full rounded-xl border border-white/[0.16] bg-black/26 pr-4 pl-11.5 text-[15px] font-medium text-white shadow-[inset_0_1px_2px_rgba(0,0,0,0.28)] placeholder:font-normal placeholder:text-zinc-400 hover:border-white/[0.24] focus:border-ice/65 focus:bg-black/34 focus:shadow-[0_0_0_3px_rgba(244,244,247,0.14),inset_0_1px_0_rgba(255,255,255,0.10)] focus:outline-none disabled:opacity-55"
              />
            </label>

            {errorMsg && (
              <div
                role="alert"
                className="wl-animate-fade relative flex items-start gap-2.5 rounded-xl border border-crimson/35 bg-crimson/14 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-zinc-100"
              >
                <AlertCircle size={16} className="mt-0.5 shrink-0 text-crimson" />
                <span>{errorMsg}</span>
              </div>
            )}

            <div className="flex items-center gap-2.5 pt-0.5">
              <button
                type="button"
                disabled={verifying}
                onClick={() => setAddingAccount(false)}
                className="endurance-press inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl border border-white/[0.12] bg-white/[0.05] px-4 text-[13.5px] font-medium text-zinc-200 hover:border-white/[0.22] hover:bg-white/[0.10] hover:text-white disabled:opacity-40"
              >
                <ArrowLeft size={15} />
                {isEs ? "Volver" : "Back"}
              </button>

              <button
                type="submit"
                disabled={verifying || !nick.trim()}
                className="wl-btn-primary relative flex h-11 flex-1 items-center justify-center gap-2 rounded-xl px-5 text-[14.5px] shadow-[inset_0_1px_0_#ffffff,0_8px_22px_rgba(6,10,18,0.28)]"
              >
                {verifying ? (
                  <RefreshCw size={16} className="animate-spin" />
                ) : (
                  <>
                    <span>{t.homeStartBtn}</span>
                    <ArrowRight size={16} />
                  </>
                )}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
