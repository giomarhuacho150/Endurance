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
      <Panel className="relative w-full max-w-[468px] overflow-hidden border-white/[0.11] border-t-white/[0.18] bg-[#0D0D10]/74 p-7 shadow-[0_24px_80px_rgba(0,0,0,0.6)] backdrop-blur-xl sm:p-9">
        {/* Subtle warm gold top halo */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-40"
          style={{
            background:
              "radial-gradient(ellipse 80% 70% at 50% 0%, rgba(226, 184, 102, 0.12), transparent 72%)",
          }}
        />

        {/* Language switch */}
        <div className="relative mb-2 flex justify-end">
          <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#08080A]/65 p-0.5 text-[11.5px] font-semibold">
            {(["es", "en"] as const).map((lang) => (
              <button
                key={lang}
                type="button"
                onClick={() => onChangeLanguage(lang)}
                className={`rounded-md px-2.5 py-1 uppercase transition-colors ${
                  language === lang
                    ? "bg-[#FAFAFA] text-[#08080A]"
                    : "text-[#8E8E93] hover:text-[#FAFAFA]"
                }`}
              >
                {lang}
              </button>
            ))}
          </div>
        </div>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="relative flex flex-col items-center space-y-6"
        >
          {/* Enlarged Brand emblem & welcome copy */}
          <div className="flex flex-col items-center text-center">
            <div className="relative mb-4">
              <div className="absolute -inset-3 rounded-3xl bg-[#E2B866]/16 blur-xl" />
              <div className="relative">
                <PandoraShieldMark size={76} />
              </div>
            </div>
            <h1 className="text-[28px] font-semibold tracking-tight text-[#FAFAFA]">
              Pandora
            </h1>
            <p className="mt-1.5 max-w-[330px] text-[13.5px] leading-relaxed text-[#98989F]">
              {t.welcomeSubtitle}
            </p>
          </div>

          {/* Character input & Region selector */}
          <div className="w-full space-y-4">
            <div className="relative">
              <User className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[#8E8E93]" />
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
                className="wl-input w-full rounded-xl py-3.5 pr-4 pl-10 text-[15px] font-medium"
              />
            </div>

            <div className="space-y-1.5">
              <div className="px-0.5 text-[12px] font-medium text-[#98989F]">
                {t.welcomeRegionLabel}
              </div>
              <div
                role="radiogroup"
                aria-label={t.welcomeRegionLabel}
                className="grid grid-cols-3 gap-1.5 rounded-xl border border-white/[0.08] bg-[#08080A]/80 p-1.5"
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
                      className={`rounded-lg py-2.5 text-[13px] font-semibold transition-all duration-150 active:scale-[0.97] ${
                        selected
                          ? "bg-[#FAFAFA] text-[#08080A] shadow-sm"
                          : "text-[#98989F] hover:bg-white/[0.05] hover:text-[#FAFAFA]"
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
                className="wl-animate-fade flex items-start gap-2.5 rounded-xl border border-[#F87171]/30 bg-[#F87171]/10 px-3.5 py-3 text-[13px] leading-snug text-[#FCA5A5]"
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
            className="wl-btn-primary group inline-flex w-full items-center justify-center gap-2 rounded-xl px-5 py-3.5 text-[15px]"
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
            <div className="w-full space-y-2 border-t border-white/[0.06] pt-4">
              <div className="text-center text-[11.5px] font-medium text-[#8E8E93]">
                {language === "es"
                  ? "O vuelve a una región vinculada"
                  : "Or switch back to a linked region"}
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
                    <span className="font-semibold text-[#FAFAFA]">
                      {entry.playerName}
                    </span>
                    <span className="text-[#8E8E93]">·</span>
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
