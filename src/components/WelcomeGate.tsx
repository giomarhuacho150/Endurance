import { useEffect, useState } from "react";
import { AlertCircle, ArrowRight, RefreshCw, User } from "lucide-react";
import { PandoraShieldMark } from "./Sidebar";
import { Panel } from "./ui";
import { serverLabel, TEXT } from "../lib/i18n";
import type { AlbionServer, Language } from "../types/pandora";

interface WelcomeGateProps {
  language: Language;
  initialServer: AlbionServer;
  initialNick?: string | null;
  verifying: boolean;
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
  onChangeLanguage,
  onVerifyPlayer,
}: WelcomeGateProps) {
  const t = TEXT[language];
  const [nick, setNick] = useState(initialNick ?? "");
  const [server, setServer] = useState<AlbionServer>(initialServer);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setServer(initialServer);
  }, [initialServer]);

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
      <Panel className="relative w-full max-w-[460px] overflow-hidden border-white/[0.11] bg-[#0C0C0F]/84 p-7 shadow-[0_24px_80px_rgba(0,0,0,0.65)] sm:p-9">
        {/* Subtle warm gold top halo */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-40"
          style={{
            background:
              "radial-gradient(ellipse 80% 70% at 50% 0%, rgba(226, 184, 102, 0.14), transparent 72%)",
          }}
        />

        {/* Language switch */}
        <div className="relative mb-2 flex justify-end">
          <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#08080A]/80 p-0.5 text-[11.5px] font-semibold">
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
          {/* Brand emblem & welcome copy */}
          <div className="flex flex-col items-center text-center">
            <div className="relative mb-3.5">
              <div className="absolute -inset-3 rounded-3xl bg-[#E2B866]/18 blur-xl" />
              <div className="relative">
                <PandoraShieldMark size={64} />
              </div>
            </div>
            <h1 className="text-[26px] font-bold tracking-tight text-[#FAFAFA]">
              Pandora
            </h1>
            <p className="mt-1.5 max-w-[320px] text-[13.5px] leading-relaxed text-[#98989F]">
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
        </form>
      </Panel>
    </div>
  );
}
