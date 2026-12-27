import { useEffect, useState } from "react";
import { AlertCircle, ArrowRight, RefreshCw, User } from "lucide-react";
import { PandoraShieldMark } from "./Sidebar";
import { Panel } from "./ui";
import { serverLabel, TEXT } from "../lib/i18n";
import type { AlbionServer, Language } from "../types/pandora";

interface SavedRegionEntry {
  server: AlbionServer;
  playerName: string;
}

interface WelcomeGateProps {
  language: Language;
  initialServer: AlbionServer;
  initialNick?: string | null;
  verifying: boolean;
  savedRegions?: SavedRegionEntry[];
  onSelectSavedRegion?: (server: AlbionServer) => void;
  onChangeLanguage: (lang: Language) => void;
  onVerifyPlayer: (
    server: AlbionServer,
    nick: string,
  ) => Promise<{ ok: boolean; error?: string }>;
}

const SERVERS: AlbionServer[] = ["americas", "europe", "asia"];

export function WelcomeGate({
  language,
  initialServer,
  initialNick,
  verifying,
  savedRegions = [],
  onSelectSavedRegion,
  onChangeLanguage,
  onVerifyPlayer,
}: WelcomeGateProps) {
  const t = TEXT[language];
  const [nick, setNick] = useState(initialNick ?? "");
  const [server, setServer] = useState<AlbionServer>(initialServer);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setServer(initialServer);
    setNick(initialNick ?? "");
    setErrorMsg(null);
  }, [initialServer, initialNick]);

  const otherSavedRegions = savedRegions.filter(
    (entry) => entry.server !== server,
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const clean = nick.trim();
    if (!clean || verifying) return;
    setErrorMsg(null);

    const res = await onVerifyPlayer(server, clean);
    if (!res.ok) {
      setErrorMsg(
        res.error ||
          (language === "es"
            ? `No encontramos a "${clean}" en ${serverLabel(server, language)}. Revisa el nombre o cambia de región.`
            : `We couldn't find "${clean}" in ${serverLabel(server, language)}. Check the name or switch region.`),
      );
    }
  }

  return (
    <div className="relative z-10 flex min-h-screen w-full items-center justify-center px-5 py-8">
      <Panel className="relative w-full max-w-[448px] overflow-hidden border-white/[0.13] border-t-white/[0.2] bg-[#0C0C10]/84 p-6 shadow-[0_24px_72px_rgba(0,0,0,0.62)] backdrop-blur-xl sm:p-7">
        {/* Subtle warm gold top halo */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-36"
          style={{
            background:
              "radial-gradient(ellipse 80% 70% at 50% 0%, rgba(226, 184, 102, 0.1), transparent 72%)",
          }}
        />

        {/* Language switch */}
        <div className="relative mb-2 flex justify-end">
          <div className="inline-flex rounded-lg border border-white/[0.1] bg-[#08080C]/80 p-0.5 text-[11.5px] font-semibold">
            {(["es", "en"] as const).map((lang) => (
              <button
                key={lang}
                type="button"
                onClick={() => onChangeLanguage(lang)}
                className={`rounded-md px-2.5 py-1 uppercase transition-colors ${
                  language === lang
                    ? "bg-zinc-50 text-[#08080A]"
                    : "text-zinc-400 hover:text-zinc-100"
                }`}
              >
                {lang}
              </button>
            ))}
          </div>
        </div>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="relative flex flex-col items-center space-y-5"
        >
          {/* Brand emblem & welcome copy */}
          <div className="flex flex-col items-center text-center">
            <div className="relative mb-3.5">
              <div className="absolute -inset-2.5 rounded-2xl bg-[#E2B866]/14 blur-xl" />
              <div className="relative">
                <PandoraShieldMark size={68} />
              </div>
            </div>
            <h1 className="text-[26px] font-semibold tracking-tight text-zinc-50">
              Pandora
            </h1>
            <p className="mt-1 max-w-[320px] text-[13px] leading-relaxed text-zinc-300">
              {t.welcomeSubtitle}
            </p>
          </div>

          {/* Character input & Region selector */}
          <div className="w-full space-y-3.5">
            <div className="relative">
              <User className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-400" />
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
                className="wl-input w-full rounded-lg py-3 pr-4 pl-10 text-[14.5px] font-medium"
              />
            </div>

            <div className="space-y-1.5">
              <div className="px-0.5 text-[12px] font-medium text-zinc-300">
                {t.welcomeRegionLabel}
              </div>
              <div
                role="radiogroup"
                aria-label={t.welcomeRegionLabel}
                className="grid grid-cols-3 gap-1.5 rounded-lg border border-white/[0.1] bg-[#08080C]/85 p-1"
              >
                {SERVERS.map((srv) => {
                  const selected = server === srv;
                  return (
                    <button
                      key={srv}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={verifying}
                      onClick={() => {
                        setServer(srv);
                        if (errorMsg) setErrorMsg(null);
                      }}
                      className={`rounded-md py-2 text-[13px] font-semibold transition-all duration-150 active:scale-[0.97] ${
                        selected
                          ? "bg-zinc-50 text-[#08080A] shadow-sm"
                          : "text-zinc-300 hover:bg-white/[0.06] hover:text-zinc-50"
                      }`}
                    >
                      {serverLabel(srv, language)}
                    </button>
                  );
                })}
              </div>
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="wl-animate-fade flex items-start gap-2.5 rounded-lg border border-[#F87171]/35 bg-[#F87171]/12 px-3.5 py-2.5 text-[13px] leading-snug text-[#FCA5A5]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#F87171]" />
                <span>{errorMsg}</span>
              </div>
            )}
          </div>

          {/* Primary Enter Button */}
          <button
            type="submit"
            disabled={verifying || !nick.trim()}
            className="wl-btn-primary group inline-flex w-full items-center justify-center gap-2 rounded-lg px-5 py-3 text-[14.5px]"
          >
            {verifying ? (
              <>
                <RefreshCw className="h-4 w-4 animate-spin" />
                <span>{t.welcomeCheckingBtn}</span>
              </>
            ) : (
              <>
                <span>{t.homeStartBtn}</span>
                <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5" />
              </>
            )}
          </button>

          {/* Quick jump back to already-linked regions when switching to an unlinked server */}
          {otherSavedRegions.length > 0 && onSelectSavedRegion && (
            <div className="w-full space-y-2 border-t border-white/[0.08] pt-3.5">
              <div className="text-center text-[12px] font-medium text-zinc-400">
                {language === "es"
                  ? "Regiones vinculadas"
                  : "Linked regions"}
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                {otherSavedRegions.map((entry) => (
                  <button
                    key={entry.server}
                    type="button"
                    disabled={verifying}
                    onClick={() => onSelectSavedRegion(entry.server)}
                    className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px]"
                  >
                    <span className="font-semibold text-zinc-50">
                      {entry.playerName}
                    </span>
                    <span className="text-zinc-400">·</span>
                    <span className="text-[#E2B866]">
                      {serverLabel(entry.server, language)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </form>
      </Panel>
    </div>
  );
}
