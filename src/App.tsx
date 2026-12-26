import { useCallback, useEffect, useState } from "react";
import { Sidebar, type ActiveTab } from "./components/Sidebar";
import { api } from "./lib/tauri";
import type {
  AppConfig,
  GuildProfile,
  Language,
} from "./types/whiteledger";
import { AuditorSplitsView } from "./views/AuditorSplitsView";
import { MarketView } from "./views/MarketView";
import { RegearsView } from "./views/RegearsView";
import { SettingsProfileView } from "./views/SettingsProfileView";

const FALLBACK_CONFIG: AppConfig = {
  language: "es",
  active_server: "americas",
  active_profile_id: null,
  price_cache_ttl_secs: 900,
  cta_min_assists: 5,
  dedupe_window_secs: 5,
};

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("auditor");
  const [config, setConfig] = useState<AppConfig>(FALLBACK_CONFIG);
  const [activeProfile, setActiveProfile] = useState<GuildProfile | null>(null);
  const [profiles, setProfiles] = useState<GuildProfile[]>([]);
  const [toast, setToast] = useState<string | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  const reloadBootstrap = useCallback(async () => {
    try {
      const payload = await api.bootstrapApp();
      setConfig(payload.config);
      setActiveProfile(payload.active_profile);
      setProfiles(payload.profiles);
    } catch {
      /* gracefully allow browser preview without Tauri runtime */
    }
  }, []);

  useEffect(() => {
    reloadBootstrap();
  }, [reloadBootstrap]);

  async function handleChangeLanguage(lang: Language) {
    const nextConfig: AppConfig = { ...config, language: lang };
    setConfig(nextConfig);
    try {
      await api.saveAppConfig(nextConfig);
    } catch {
      /* ignore outside Tauri */
    }
  }

  async function handleProfileSaved(saved: GuildProfile) {
    setActiveProfile(saved);
    setConfig((prev) => ({
      ...prev,
      active_profile_id: saved.id,
      active_server: saved.server,
    }));
    await reloadBootstrap();
  }

  async function handleSelectProfile(profileId: string) {
    try {
      const active = await api.setActiveGuildProfile(profileId);
      setActiveProfile(active);
      await reloadBootstrap();
    } catch (err) {
      notify(String(err));
    }
  }

  const activeServer = activeProfile?.server ?? config.active_server;

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-zinc-950 text-zinc-100">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        language={config.language}
        onChangeLanguage={handleChangeLanguage}
        activeServer={activeServer}
        activeProfile={activeProfile}
      />

      <main className="relative flex-1 overflow-y-auto bg-zinc-950 px-6 py-6 lg:px-8">
        <div className="mx-auto max-w-7xl">
          {activeTab === "auditor" && (
            <AuditorSplitsView
              language={config.language}
              activeProfile={activeProfile}
              onNotify={notify}
            />
          )}
          {activeTab === "market" && (
            <MarketView
              language={config.language}
              defaultServer={activeServer}
              onNotify={notify}
            />
          )}
          {activeTab === "regears" && (
            <RegearsView
              language={config.language}
              activeProfile={activeProfile}
              defaultServer={activeServer}
              onNotify={notify}
            />
          )}
          {activeTab === "settings" && (
            <SettingsProfileView
              language={config.language}
              profiles={profiles}
              activeProfile={activeProfile}
              onProfileSaved={handleProfileSaved}
              onSelectProfile={handleSelectProfile}
              onNotify={notify}
            />
          )}
        </div>

        {toast && (
          <div className="fixed right-6 bottom-6 z-50 rounded-lg border border-amber-500/40 bg-zinc-900/95 px-4 py-2.5 text-xs font-medium text-amber-200 shadow-xl backdrop-blur">
            {toast}
          </div>
        )}
      </main>
    </div>
  );
}
