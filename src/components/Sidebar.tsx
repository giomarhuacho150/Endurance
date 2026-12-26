import {
  Coins,
  Scale,
  Settings2,
  ShieldCheck,
  Database as DbIcon,
  Globe,
} from "lucide-react";
import { serverLabel, TEXT } from "../lib/i18n";
import type { AlbionServer, GuildProfile, Language } from "../types/whiteledger";

export type ActiveTab = "auditor" | "market" | "regears" | "settings";

interface SidebarProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  language: Language;
  onChangeLanguage: (lang: Language) => void;
  activeServer: AlbionServer;
  activeProfile: GuildProfile | null;
}

export function Sidebar({
  activeTab,
  onSelectTab,
  language,
  onChangeLanguage,
  activeServer,
  activeProfile,
}: SidebarProps) {
  const t = TEXT[language];

  const navItems: { id: ActiveTab; label: string; icon: typeof Scale }[] = [
    { id: "auditor", label: t.navAuditor, icon: Scale },
    { id: "market", label: t.navMarket, icon: Coins },
    { id: "regears", label: t.navRegears, icon: ShieldCheck },
    { id: "settings", label: t.navSettings, icon: Settings2 },
  ];

  return (
    <aside className="flex h-screen w-64 shrink-0 flex-col border-r border-zinc-800/90 bg-zinc-950 text-zinc-200">
      {/* Brand Header */}
      <div className="flex items-center gap-3 border-b border-zinc-800/80 px-5 py-4">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-amber-500/40 bg-zinc-900 shadow-inner">
          <div className="flex gap-1">
            <span className="h-4 w-1 rounded-sm bg-amber-400" />
            <div className="flex flex-col justify-between py-0.5">
              <span className="h-0.5 w-3 rounded bg-zinc-100" />
              <span className="h-0.5 w-2 rounded bg-zinc-300" />
              <span className="h-0.5 w-3 rounded bg-zinc-100" />
            </div>
          </div>
        </div>
        <div>
          <div className="flex items-center gap-1.5">
            <h1 className="text-sm font-semibold tracking-wide text-zinc-100">
              WhiteLedger
            </h1>
            <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium text-amber-400">
              v0.1
            </span>
          </div>
          <p className="text-[11px] text-zinc-500">Albion Companion</p>
        </div>
      </div>

      {/* Active Guild Summary */}
      <div className="border-b border-zinc-800/80 px-4 py-3">
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2.5">
          <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
            {t.activeProfile}
          </div>
          <div className="mt-0.5 truncate text-sm font-medium text-zinc-100">
            {activeProfile?.name ?? "WhiteLedger Guild"}
          </div>
          <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-zinc-400">
            <Globe className="h-3 w-3 text-amber-400" />
            <span>{serverLabel(activeServer, language)}</span>
          </div>
        </div>
      </div>

      {/* Navigation */}
      <nav className="flex-1 space-y-1 px-3 py-4">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors ${
                active
                  ? "border border-amber-500/30 bg-amber-500/10 text-amber-200"
                  : "border border-transparent text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
              }`}
            >
              <Icon
                className={`h-4 w-4 ${active ? "text-amber-400" : "text-zinc-500"}`}
              />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Footer: Language + Compliance */}
      <div className="space-y-3 border-t border-zinc-800/80 p-4">
        <div className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-900 p-1">
          <button
            type="button"
            onClick={() => onChangeLanguage("es")}
            className={`flex-1 rounded-md py-1 text-xs font-medium transition ${
              language === "es"
                ? "bg-zinc-800 text-zinc-100 shadow-sm"
                : "text-zinc-500 hover:text-zinc-300"
            }`}
          >
            Español
          </button>
          <button
            type="button"
            onClick={() => onChangeLanguage("en")}
            className={`flex-1 rounded-md py-1 text-xs font-medium transition ${
              language === "en"
                ? "bg-zinc-800 text-zinc-100 shadow-sm"
                : "text-zinc-500 hover:text-zinc-300"
            }`}
          >
            English
          </button>
        </div>

        <div className="flex items-center gap-2 text-[11px] text-zinc-500">
          <DbIcon className="h-3.5 w-3.5 shrink-0 text-emerald-500/80" />
          <span className="truncate">{t.offlineSqlBadge}</span>
        </div>
        <div className="text-[10px] text-zinc-600">{t.appTagline}</div>
      </div>
    </aside>
  );
}
