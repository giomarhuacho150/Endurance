import {
  Building2,
  Calculator,
  ClipboardCheck,
  Globe,
  Settings2,
  ShieldCheck,
  TrendingUp,
} from "lucide-react";
import { serverLabel, TEXT } from "../lib/i18n";
import type { AlbionServer, GuildProfile, Language } from "../types/whiteledger";

export type ActiveTab =
  | "audit"
  | "splits"
  | "market"
  | "guild"
  | "regears"
  | "settings";

interface SidebarProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  language: Language;
  onChangeLanguage: (lang: Language) => void;
  activeServer: AlbionServer;
  activeProfile: GuildProfile | null;
}

interface NavItem {
  id: ActiveTab;
  label: string;
  icon: typeof ClipboardCheck;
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

  const economyItems: NavItem[] = [
    { id: "audit", label: t.navAudit, icon: ClipboardCheck },
    { id: "splits", label: t.navSplits, icon: Calculator },
    { id: "market", label: t.navMarket, icon: TrendingUp },
  ];

  const officerItems: NavItem[] = [
    { id: "guild", label: t.navGuild, icon: Building2 },
    { id: "regears", label: t.navRegears, icon: ShieldCheck },
  ];

  function renderNavButton(item: NavItem) {
    const Icon = item.icon;
    const active = activeTab === item.id;
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => onSelectTab(item.id)}
        className={`group flex w-full items-center gap-2.5 rounded-md border px-2.5 py-2 text-left text-[13px] font-medium transition-colors ${
          active
            ? "border-white/[0.11] bg-[#161922] text-zinc-100"
            : "border-transparent text-zinc-400 hover:bg-white/[0.03] hover:text-zinc-200"
        }`}
      >
        <Icon
          className={`h-4 w-4 shrink-0 transition-colors ${
            active ? "text-zinc-100" : "text-zinc-500 group-hover:text-zinc-300"
          }`}
        />
        <span className="truncate">{item.label}</span>
      </button>
    );
  }

  return (
    <aside className="flex h-screen w-60 shrink-0 flex-col border-r border-white/[0.07] bg-[#0B0C10] text-zinc-200">
      {/* Brand Header */}
      <div className="flex items-center gap-2.5 border-b border-white/[0.07] px-4 py-3.5">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-white/[0.12] bg-[#111318]">
          <div className="flex gap-1">
            <span className="h-3.5 w-1 rounded-[1px] bg-zinc-100" />
            <div className="flex flex-col justify-between py-0.5">
              <span className="h-0.5 w-2.5 rounded-full bg-zinc-300" />
              <span className="h-0.5 w-1.5 rounded-full bg-zinc-500" />
              <span className="h-0.5 w-2.5 rounded-full bg-zinc-300" />
            </div>
          </div>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <h1 className="truncate text-sm font-semibold tracking-tight text-zinc-100">
              WhiteLedger
            </h1>
            <span className="num-mono rounded border border-white/[0.08] bg-[#111318] px-1.5 py-0.5 text-[10px] text-zinc-400">
              v0.1
            </span>
          </div>
          <p className="truncate text-[11px] text-zinc-500">Albion Companion</p>
        </div>
      </div>

      {/* Active Guild Context */}
      <div className="border-b border-white/[0.07] px-3 py-3">
        <button
          type="button"
          onClick={() => onSelectTab("guild")}
          className="w-full rounded-md border border-white/[0.07] bg-[#111318] px-3 py-2 text-left transition-colors hover:border-white/[0.15]"
        >
          <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
            {t.activeProfile}
          </div>
          <div className="mt-0.5 truncate text-xs font-medium text-zinc-100">
            {activeProfile?.name ?? "WhiteLedger Guild"}
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-zinc-400">
            <Globe className="h-3 w-3 text-zinc-500" />
            <span className="truncate">
              {serverLabel(activeServer, language)}
            </span>
          </div>
        </button>
      </div>

      {/* Grouped Navigation */}
      <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
        <div>
          <div className="mb-1.5 px-2.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-500">
            {t.groupEconomy}
          </div>
          <div className="space-y-0.5">{economyItems.map(renderNavButton)}</div>
        </div>

        <div>
          <div className="mb-1.5 px-2.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-500">
            {t.groupOfficers}
          </div>
          <div className="space-y-0.5">{officerItems.map(renderNavButton)}</div>
        </div>
      </nav>

      {/* Footer: Settings + Quick Language Switch */}
      <div className="space-y-2.5 border-t border-white/[0.07] p-3">
        {renderNavButton({
          id: "settings",
          label: t.navSettings,
          icon: Settings2,
        })}

        <div className="flex items-center rounded-md border border-white/[0.07] bg-[#111318] p-0.5">
          <button
            type="button"
            onClick={() => onChangeLanguage("es")}
            className={`flex-1 rounded py-1 text-[11px] font-medium transition-colors ${
              language === "es"
                ? "bg-zinc-200 text-[#090A0D]"
                : "text-zinc-500 hover:text-zinc-300"
            }`}
          >
            ES
          </button>
          <button
            type="button"
            onClick={() => onChangeLanguage("en")}
            className={`flex-1 rounded py-1 text-[11px] font-medium transition-colors ${
              language === "en"
                ? "bg-zinc-200 text-[#090A0D]"
                : "text-zinc-500 hover:text-zinc-300"
            }`}
          >
            EN
          </button>
        </div>

        <div className="px-1 text-[10px] text-zinc-600">{t.appTagline}</div>
      </div>
    </aside>
  );
}
