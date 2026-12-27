import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Globe,
  Plus,
  RefreshCw,
  User,
  X,
} from "lucide-react";
import { PlayerAvatar } from "./PlayerAvatar";
import { serverArtworkPath } from "./ServerSelectorModal";
import { PandoraShieldMark } from "./TopNav";
import { resolvePlayerAvatar, resolvePlayerAvatarFrame } from "../lib/avatar";
import { serverLabel, TEXT } from "../lib/i18n";
import type { SavedPlayerProfile } from "../lib/savedProfiles";
import type { AlbionServer, AppConfig, Language } from "../types/pandora";

interface WelcomeGateProps {
  language: Language;
  config: AppConfig;
  activeServer: AlbionServer;
  savedProfiles: SavedPlayerProfile[];
  verifying: boolean;
  onOpenServerSelector: () => void;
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
  savedProfiles,
  verifying,
  onOpenServerSelector,
  onEnterSavedProfile,
  onVerifyNewPlayer,
  onRemoveSavedProfile,
}: WelcomeGateProps) {
  const t = TEXT[language];
  const isEs = language === "es";

  const [addingAccount, setAddingAccount] = useState(
    () => savedProfiles.length === 0,
  );
  const [serverScope, setServerScope] = useState<"active" | "all">("all");
  const [nick, setNick] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (savedProfiles.length === 0) {
      setAddingAccount(true);
    }
  }, [savedProfiles.length]);

  useEffect(() => {
    setErrorMsg(null);
  }, [activeServer]);

  const hasMultipleServers = useMemo(() => {
    const servers = new Set(savedProfiles.map((p) => p.server));
    return (
      servers.size > 1 ||
      (savedProfiles.length > 0 && !servers.has(activeServer))
    );
  }, [savedProfiles, activeServer]);

  const activeServerCount = useMemo(
    () => savedProfiles.filter((p) => p.server === activeServer).length,
    [savedProfiles, activeServer],
  );

  const orderedProfiles = useMemo(() => {
    const base =
      serverScope === "active" && activeServerCount > 0
        ? savedProfiles.filter((p) => p.server === activeServer)
        : savedProfiles;
    return [...base].sort((a, b) => {
      const aActive = a.server === activeServer ? 1 : 0;
      const bActive = b.server === activeServer ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      return b.lastUsedAtMs - a.lastUsedAtMs;
    });
  }, [savedProfiles, activeServer, serverScope, activeServerCount]);

  async function handleSubmitAddAccount(e: React.FormEvent) {
    e.preventDefault();
    const clean = nick.trim();
    if (!clean || verifying) return;
    setErrorMsg(null);

    const res = await onVerifyNewPlayer(activeServer, clean);
    if (!res.ok) {
      setErrorMsg(
        res.error ||
          (isEs
            ? `No encontramos a "${clean}" en ${serverLabel(activeServer, language)}.`
            : `We couldn't find "${clean}" on ${serverLabel(activeServer, language)}.`),
      );
    } else {
      setNick("");
      setAddingAccount(false);
    }
  }

  const activeArtwork = serverArtworkPath(activeServer);

  return (
    <div className="relative z-10 flex min-h-screen w-full flex-col overflow-y-auto bg-[#0B0E14]">
      {/* Subtle Atmospheric Backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
      >
        <img
          src={activeArtwork}
          alt=""
          className="h-full w-full scale-105 object-cover object-center opacity-[0.14] blur-[3px] saturate-[0.75] transition-all duration-700"
        />
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(ellipse 75% 65% at 50% 42%, rgba(18, 23, 33, 0.52) 0%, rgba(11, 14, 20, 0.94) 72%, rgba(11, 14, 20, 0.99) 100%)",
          }}
        />
      </div>

      {/* Ultra-Minimal Top Header: Logo Left, Server Switcher Right */}
      <header className="relative z-20 flex w-full items-center justify-between px-6 py-5 sm:px-10">
        <div className="flex items-center gap-3">
          <PandoraShieldMark size={36} />
          <span className="text-[18px] font-semibold tracking-tight text-zinc-100">
            Pandora
          </span>
        </div>

        <button
          type="button"
          onClick={onOpenServerSelector}
          className="wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-[13px]"
        >
          <Globe className="h-4 w-4 text-zinc-400" />
          <span>{isEs ? "Cambiar de servidor" : "Change server"}</span>
          <span className="h-3.5 w-[1px] bg-white/[0.12]" />
          <span className="font-semibold text-white">
            {serverLabel(activeServer, language)}
          </span>
        </button>
      </header>

      {/* Center Profile Selector */}
      <main className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 py-8">
        <div className="wl-animate-gate flex w-full max-w-[1040px] flex-col items-center">
          <h1 className="text-center text-[32px] font-bold tracking-tight text-zinc-100 sm:text-[40px]">
            {isEs ? "¿Quién juega hoy?" : "Who's playing today?"}
          </h1>

          {hasMultipleServers && activeServerCount > 0 && (
            <div className="mt-4 inline-flex items-center rounded-lg border border-white/[0.08] bg-[#121721]/90 p-0.5 text-[12px]">
              <button
                type="button"
                onClick={() => setServerScope("all")}
                className={`rounded-md px-3 py-1 font-medium transition-colors ${
                  serverScope === "all"
                    ? "bg-zinc-100 font-semibold text-zinc-950"
                    : "text-zinc-400 hover:text-zinc-100"
                }`}
              >
                {isEs
                  ? `Todas (${savedProfiles.length})`
                  : `All (${savedProfiles.length})`}
              </button>
              <button
                type="button"
                onClick={() => setServerScope("active")}
                className={`rounded-md px-3 py-1 font-medium transition-colors ${
                  serverScope === "active"
                    ? "bg-zinc-100 font-semibold text-zinc-950"
                    : "text-zinc-400 hover:text-zinc-100"
                }`}
              >
                {serverLabel(activeServer, language)} ({activeServerCount})
              </button>
            </div>
          )}

          {/* Larger, Frameless Circular Profile Tiles */}
          <div className="mt-10 flex flex-wrap items-start justify-center gap-7 sm:gap-9">
            {orderedProfiles.map((profile) => {
              const avatarSrc = resolvePlayerAvatar(config, profile.playerName);
              const avatarFrame = resolvePlayerAvatarFrame(
                config,
                profile.playerName,
              );
              const matchesActiveServer = profile.server === activeServer;

              return (
                <div
                  key={profile.key}
                  className={`group/tile relative flex w-[164px] flex-col items-center transition-opacity duration-200 sm:w-[172px] ${
                    matchesActiveServer
                      ? "opacity-100"
                      : "opacity-65 hover:opacity-100"
                  }`}
                >
                  <button
                    type="button"
                    disabled={verifying}
                    onClick={() => void onEnterSavedProfile(profile)}
                    className="group relative flex h-[156px] w-[156px] items-center justify-center rounded-full bg-transparent transition-transform duration-200 ease-out hover:scale-[1.05] focus:outline-none disabled:opacity-60 sm:h-[164px] sm:w-[164px]"
                  >
                    <PlayerAvatar
                      src={avatarSrc}
                      playerName={profile.playerName}
                      frame={avatarFrame}
                      className="h-full w-full"
                    />
                  </button>

                  {/* Player Name, Region Badge & Guild */}
                  <div className="mt-3 flex w-full flex-col items-center text-center">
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
                        className="rounded p-0.5 text-zinc-500 opacity-0 transition-all hover:bg-white/[0.08] hover:text-rose-300 group-hover/tile:opacity-100"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <span
                      className={`mt-1 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-none ${
                        matchesActiveServer
                          ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                          : "border-white/[0.09] bg-white/[0.04] text-zinc-400"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          matchesActiveServer
                            ? "bg-emerald-400"
                            : "bg-zinc-500"
                        }`}
                      />
                      <span>{serverLabel(profile.server, language)}</span>
                    </span>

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

            {/* + Añadir cuenta Tile */}
            <div className="flex w-[164px] flex-col items-center sm:w-[172px]">
              <button
                type="button"
                disabled={verifying}
                onClick={() => {
                  setErrorMsg(null);
                  setAddingAccount((prev) => !prev);
                }}
                className={`group flex h-[156px] w-[156px] flex-col items-center justify-center rounded-full border border-dashed bg-[#121721]/65 transition-all duration-200 hover:scale-[1.04] hover:border-white/30 hover:bg-[#181F2C]/90 sm:h-[164px] sm:w-[164px] ${
                  addingAccount
                    ? "border-white/35 bg-[#181F2C]/95"
                    : "border-white/[0.14]"
                }`}
              >
                <span className="flex h-12 w-12 items-center justify-center rounded-full border border-white/[0.1] bg-white/[0.05] text-zinc-300 transition-colors group-hover:border-white/25 group-hover:text-white">
                  <Plus className="h-6 w-6" />
                </span>
              </button>
              <div className="mt-3 text-center text-[15px] font-medium text-zinc-400">
                {isEs ? "Añadir cuenta" : "Add account"}
              </div>
            </div>
          </div>

          {/* Add Account Verification Panel */}
          {addingAccount && (
            <form
              onSubmit={(e) => void handleSubmitAddAccount(e)}
              className="wl-animate-card mt-9 w-full max-w-[460px] rounded-xl border border-white/[0.09] bg-[#121721] p-5 shadow-[0_20px_54px_rgba(0,0,0,0.65)]"
            >
              <div className="mb-3.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[14px] font-semibold text-zinc-100">
                    {isEs ? "Vincular personaje" : "Link character"}
                  </span>
                  <button
                    type="button"
                    onClick={onOpenServerSelector}
                    className="rounded-md border border-white/[0.1] bg-white/[0.05] px-2 py-0.5 text-[11.5px] font-medium text-zinc-300 transition-colors hover:bg-white/[0.1] hover:text-white"
                  >
                    {serverLabel(activeServer, language)}
                  </button>
                </div>

                {orderedProfiles.length > 0 && (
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
                  className="wl-animate-fade mt-3 flex items-start gap-2 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-[12.5px] text-rose-300"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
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
