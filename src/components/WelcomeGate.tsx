import { useDismissLayer } from "../lib/shortcuts";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  ArrowRight,
  Plus,
  RefreshCw,
  Swords,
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
import { CardArt } from "./BannerArt";
import {
  BUILTIN_PROFILE_BANNERS,
  loadPlayerShowcase,
} from "../lib/profileShowcase";
import { serverLabel, formatCompactFame, TEXT } from "../lib/i18n";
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
          className="absolute inset-x-0 top-0 bottom-24 grid place-items-center"
        >
          <span className="size-[178px] rounded-full bg-canvas/90 2xl:size-[208px]" />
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
        .sort((a, b) => b.lastUsedAtMs - a.lastUsedAtMs)
        .map((profile, i) => ({
          ...profile,
          artwork:
            loadPlayerShowcase(profile.playerName).bannerUrl ||
            BUILTIN_PROFILE_BANNERS[i % BUILTIN_PROFILE_BANNERS.length],
        })),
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
          onboardingMode
          onSelectServer={handleChooseServer}
        />
      </div>
    );
  }

  const regions: AlbionServer[] = ["americas", "europe", "asia"];
  const activeArtwork = serverArtworkPath(selectedServer);

  return (
    <div className="relative isolate h-screen w-screen overflow-y-auto bg-canvas">
      <img
        key={activeArtwork}
        className="wl-animate-fade pointer-events-none fixed inset-0 -z-20 h-full w-full origin-top scale-[1.32] object-cover object-top"
        src={activeArtwork}
        alt=""
      />
      <div
        aria-hidden
        className="pointer-events-none fixed inset-0 -z-10 bg-[linear-gradient(180deg,#12141Bc9,#12141B99_25%,#12141Bce_60%,#12141B_98%)]"
      />
      <header className="flex h-[74px] items-center justify-between border-b border-white/[0.08] px-8">
        <div className="font-display flex items-center gap-2 text-[22px] font-bold">
          <PandoraShieldMark size={36} />
          Pandora
        </div>
        <button
          type="button"
          disabled={verifying}
          className="text-[13px] text-zinc-400 hover:text-white"
          onClick={() => setStep("server")}
        >
          {isEs ? "Ver servidores" : "View servers"}
        </button>
      </header>
      <main className="flex min-h-[calc(100vh-74px)] flex-col items-center justify-center gap-7 px-6 pt-8 pb-16 2xl:gap-10">
        <h1 className="text-center text-[clamp(40px,3vw,60px)] leading-tight font-bold drop-shadow-md">
          {isEs ? "¿Quién juega hoy?" : "Who's playing today?"}
        </h1>
        <div
          role="group"
          aria-label={isEs ? "Región" : "Region"}
          className="flex gap-8 border-b border-white/[0.12] px-4"
        >
          {regions.map((server) => (
            <button
              type="button"
              key={server}
              disabled={verifying}
              aria-pressed={selectedServer === server}
              className="relative px-3 pb-3 font-semibold text-zinc-400 hover:text-white aria-pressed:text-white"
              onClick={() => handleChooseServer(server)}
            >
              {serverLabel(server, language)}
              {server === selectedServer && (
                <span className="wl-animate-fade absolute inset-x-0 bottom-0 h-0.5 bg-zinc-100" />
              )}
            </button>
          ))}
        </div>
        <div
          key={selectedServer}
          className="wl-animate-card flex w-full flex-wrap justify-center gap-5"
        >
          {serverProfiles.map(({ artwork, ...profile }) => {
            return (
              <div
                key={profile.key}
                className="show-card group relative h-[clamp(316px,38vh,400px)] w-[clamp(236px,18vw,292px)]"
              >
                <button
                  type="button"
                  disabled={verifying}
                  onClick={() => void onEnterSavedProfile(profile)}
                  className="relative flex h-full w-full flex-col items-center justify-center px-4 pb-5 text-center disabled:opacity-60"
                >
                  <CardArt src={artwork} className="show-art opacity-75" />
                  <span className="absolute inset-0 bg-linear-to-t from-surface from-25% via-surface/70 to-transparent" />
                  <ProfileIdentity>
                    <span className="relative flex grow items-center">
                      <PlayerAvatar
                        alt=""
                        src={resolvePlayerAvatar(config, profile.playerName)}
                        frame={resolvePlayerAvatarFrame(
                          config,
                          profile.playerName,
                        )}
                        playerName={profile.playerName}
                        className="size-[178px] 2xl:size-[208px]"
                      />
                    </span>
                    <span className="font-display relative w-full truncate text-2xl font-bold">
                      {profile.playerName}
                    </span>
                    <span className="relative mt-1 w-full truncate text-[13px] text-zinc-400">
                      {profile.allianceName && `[${profile.allianceName}] `}
                      {profile.guildName || t.homeNoGuild}
                    </span>
                    <span className="relative mt-4 flex w-full items-center justify-center gap-2 border-t border-white/[0.08] pt-3 text-xs text-zinc-400">
                      {profile.killFame > 0 && (
                        <>
                          <Swords size={14} />
                          <strong className="font-display text-sm text-[#D4B475]">
                            {formatCompactFame(profile.killFame)}
                          </strong>
                          {isEs ? "de fama PvP" : "PvP fame"}
                        </>
                      )}
                      {!profile.killFame && (isEs ? "Jugar" : "Play")}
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
                  className="absolute top-3 right-3 rounded-md bg-black/60 p-1.5 opacity-0 transition-opacity group-hover:opacity-100 hover:text-[#D9535F] focus-visible:opacity-100"
                >
                  <X size={15} />
                </button>
              </div>
            );
          })}
          {addingAccount ? (
            <form
              onSubmit={handleSubmitAddAccount}
              className="wl-animate-card relative flex h-[clamp(316px,38vh,400px)] w-[clamp(236px,18vw,292px)] flex-col justify-center gap-4 rounded-xl border border-white/[0.16] bg-surface p-5"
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
              className="show-card group flex h-[clamp(316px,38vh,400px)] w-[clamp(236px,18vw,292px)] flex-col items-center justify-center gap-9 text-zinc-300 hover:text-white"
            >
              <span className="wl-slide grid size-[78px] rotate-45 place-items-center rounded-xl border border-white/[0.16] bg-elevated motion-safe:group-hover:scale-105">
                <Plus className="-rotate-45" strokeWidth={1.4} size={34} />
              </span>
              <span className="font-display text-lg font-semibold">
                {isEs ? "Añadir personaje" : "Add character"}
              </span>
            </button>
          )}
        </div>
      </main>
    </div>
  );
}
