import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Globe,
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
import { PandoraShieldMark } from "./TopNav";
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
      setAddingAccount(serverProfiles.length === 0);
      setErrorMsg(null);
      setNick("");
    }
  }, [step, selectedServer, serverProfiles.length]);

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
      <div className="relative z-10 h-screen w-screen overflow-hidden bg-[#09090B]">
        <DiagonalServerSelector
          language={language}
          activeServer={selectedServer}
          regionSessions={config.region_sessions ?? {}}
          onboardingMode
          onSelectServer={handleChooseServer}
        />
      </div>
    );
  }

  // Step 2: Centered Profile Picker ("¿Quién juega hoy?") scoped to selectedServer
  const activeArtwork = serverArtworkPath(selectedServer);

  return (
    <div className="relative z-10 h-screen w-screen overflow-y-auto bg-[#09090B]">
      {/* Subtle Atmospheric Backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
      >
        <img
          src={activeArtwork}
          alt=""
          className="h-full w-full scale-105 object-cover object-center opacity-[0.14] blur-[8px] saturate-[0.8]"
        />
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(ellipse 78% 58% at 50% 35%, rgba(212, 180, 117, 0.045) 0%, rgba(9, 9, 11, 0.86) 56%, rgba(9, 9, 11, 0.98) 100%)",
          }}
        />
      </div>

      {/* Centered Vertical & Horizontal Main Stage */}
      <main className="relative z-10 flex min-h-screen w-full flex-col items-center justify-center px-6 py-8">
        <div
          key={`gate-step-profiles-${selectedServer}`}
          className="wl-animate-gate flex w-full max-w-[1000px] flex-col items-center overflow-visible"
        >
          {/* Subtle Server Back Pill + Brand Mark */}
          <div className="flex items-center gap-3">
            <PandoraShieldMark size={30} />
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null);
                setStep("server");
              }}
              className="wl-btn-secondary inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[12.5px]"
            >
              <ArrowLeft className="h-3.5 w-3.5 text-zinc-400" />
              <Globe className="h-3.5 w-3.5 text-zinc-400" />
              <span className="font-semibold text-zinc-100">
                {serverLabel(selectedServer, language)}
              </span>
              <span className="text-zinc-500">·</span>
              <span className="text-zinc-400">
                {isEs ? "Cambiar servidor" : "Switch server"}
              </span>
            </button>
          </div>

          <h1 className="font-display mt-6 text-center text-[32px] font-bold leading-tight tracking-[-0.02em] text-zinc-100 sm:text-[42px]">
            {isEs ? "¿Quién juega hoy?" : "Who's playing today?"}
          </h1>

          {/* Scoped Circular Profile Tiles (overflow-visible guarantees zero frame/ring clipping) */}
          <div className="mt-9 flex w-full flex-wrap items-start justify-center gap-8 overflow-visible py-2 sm:gap-10">
            {serverProfiles.map((profile) => {
              const avatarSrc = resolvePlayerAvatar(config, profile.playerName);
              const avatarFrame = resolvePlayerAvatarFrame(
                config,
                profile.playerName,
              );

              return (
                <div
                  key={profile.key}
                  className="group/tile relative flex w-[164px] flex-col items-center overflow-visible sm:w-[174px]"
                >
                  <button
                    type="button"
                    disabled={verifying}
                    onClick={() => void onEnterSavedProfile(profile)}
                    className="group relative flex h-[152px] w-[152px] items-center justify-center overflow-visible rounded-full bg-transparent transition-transform duration-200 ease-out hover:scale-[1.05] focus:outline-none focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:ring-offset-4 focus-visible:ring-offset-[#09090B] disabled:opacity-60 sm:h-[162px] sm:w-[162px]"
                  >
                    <PlayerAvatar
                      src={avatarSrc}
                      playerName={profile.playerName}
                      frame={avatarFrame}
                      className="h-full w-full"
                    />
                  </button>

                  <div className="mt-3.5 flex w-full flex-col items-center text-center">
                    <div className="flex max-w-full items-center justify-center gap-1">
                      <span className="truncate text-[15.5px] font-semibold text-zinc-100 transition-colors group-hover/tile:text-white">
                        {profile.playerName}
                      </span>
                      <button
                        type="button"
                        onClick={() => onRemoveSavedProfile(profile)}
                        title={isEs ? "Quitar cuenta" : "Remove profile"}
                        aria-label={
                          isEs
                            ? `Quitar ${profile.playerName}`
                            : `Remove ${profile.playerName}`
                        }
                        className="rounded p-0.5 text-zinc-500 opacity-0 transition-all hover:bg-white/[0.08] hover:text-[#D9535F] group-hover/tile:opacity-100 focus-visible:opacity-100"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {profile.guildName && (
                      <div className="mt-1 w-full truncate text-[12px] text-zinc-400">
                        {profile.allianceName
                          ? `[${profile.allianceName}] ${profile.guildName}`
                          : profile.guildName}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {/* + Añadir personaje Tile */}
            <div className="flex w-[164px] flex-col items-center overflow-visible sm:w-[174px]">
              <button
                type="button"
                disabled={verifying}
                onClick={() => {
                  setErrorMsg(null);
                  setAddingAccount((prev) => !prev);
                }}
                className={`group flex h-[152px] w-[152px] flex-col items-center justify-center rounded-full border border-dashed bg-[#111113]/80 transition-all duration-200 hover:scale-[1.04] hover:border-white/30 hover:bg-[#161619]/95 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:ring-offset-4 focus-visible:ring-offset-[#09090B] sm:h-[162px] sm:w-[162px] ${
                  addingAccount
                    ? "border-white/35 bg-[#161619]/95"
                    : "border-white/[0.14]"
                }`}
              >
                <span className="flex h-12 w-12 items-center justify-center rounded-full border border-white/[0.1] bg-white/[0.05] text-zinc-300 transition-colors group-hover:border-white/25 group-hover:text-white">
                  <Plus className="h-6 w-6" />
                </span>
              </button>
              <div className="mt-3.5 text-center text-[15px] font-medium text-zinc-400">
                {isEs ? "Añadir personaje" : "Add character"}
              </div>
            </div>
          </div>

          {/* Scoped Add Character Form */}
          {addingAccount && (
            <form
              onSubmit={(e) => void handleSubmitAddAccount(e)}
              className="wl-animate-card mt-8 w-full max-w-[460px] rounded-xl border border-white/[0.09] bg-[#111113]/95 p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_20px_54px_rgba(0,0,0,0.65)]"
            >
              <div className="mb-3.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[14px] font-semibold text-zinc-100">
                    {isEs ? "Vincular personaje" : "Link character"}
                  </span>
                  <span className="rounded-md border border-white/[0.1] bg-white/[0.05] px-2 py-0.5 text-[11.5px] font-medium text-zinc-300">
                    {serverLabel(selectedServer, language)}
                  </span>
                </div>

                {serverProfiles.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setAddingAccount(false);
                      setErrorMsg(null);
                    }}
                    aria-label={isEs ? "Cerrar" : "Close"}
                    className="rounded-md p-1 text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              <div className="flex flex-col gap-2.5 sm:flex-row">
                <div className="relative flex-1">
                  <User className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                  <input
                    value={nick}
                    onChange={(e) => {
                      setNick(e.target.value);
                      if (errorMsg) setErrorMsg(null);
                    }}
                    placeholder={t.homeNickPlaceholder}
                    autoFocus
                    autoComplete="off"
                    spellCheck={false}
                    disabled={verifying}
                    className="wl-input w-full rounded-lg py-2.5 pr-3.5 pl-9 text-[14px] font-medium"
                  />
                </div>

                <button
                  type="submit"
                  disabled={verifying || !nick.trim()}
                  className="wl-btn-primary inline-flex items-center justify-center gap-2 rounded-lg px-5 py-2.5 text-[13.5px]"
                >
                  {verifying ? (
                    <>
                      <RefreshCw className="h-4 w-4 animate-spin" />
                      <span>{isEs ? "Buscando" : "Checking"}</span>
                    </>
                  ) : (
                    <>
                      <span>{t.homeStartBtn}</span>
                      <ArrowRight className="h-4 w-4" />
                    </>
                  )}
                </button>
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  className="wl-animate-fade mt-3 flex items-start gap-2 rounded-lg border border-[#D9535F]/30 bg-[#D9535F]/10 px-3 py-2 text-[12.5px] text-zinc-200"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#D9535F]" />
                  <span>{errorMsg}</span>
                </div>
              )}
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
