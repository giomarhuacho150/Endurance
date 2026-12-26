import { useCallback, useEffect, useState } from "react";
import { Sidebar, type ActiveTab } from "./components/Sidebar";
import { api } from "./lib/tauri";
import type {
  AppConfig,
  GuildProfile,
  Language,
  SplitTransferPayload,
} from "./types/whiteledger";
import { AuditView } from "./views/AuditView";
import { GuildHubView } from "./views/GuildHubView";
import { MarketView } from "./views/MarketView";
import { RegearsView } from "./views/RegearsView";
import { SettingsView } from "./views/SettingsView";
import { SplitsView } from "./views/SplitsView";

const FALLBACK_CONFIG: AppConfig = {
  language: "es",
  active_server: "americas",
  active_profile_id: null,
  price_cache_ttl_secs: 900,
  cta_min_assists: 5,
  dedupe_window_secs: 5,
};

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("audit");
  const [config, setConfig] = useState<AppConfig>(FALLBACK_CONFIG);
  const [activeProfile, setActiveProfile] = useState<GuildProfile | null>(null);
  const [profiles, setProfiles] = useState<GuildProfile[]>([]);
  const [pendingSplitTransfer, setPendingSplitTransfer] =
    useState<SplitTransferPayload | null>(null);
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
    void reloadBootstrap();
  }, [reloadBootstrap]);

  async function handleSaveConfig(nextConfig: AppConfig) {
    setConfig(nextConfig);
    try {
      await api.saveAppConfig(nextConfig);
    } catch {
      /* ignore outside Tauri */
    }
  }

  function handleChangeLanguage(lang: Language) {
    void handleSaveConfig({ ...config, language: lang });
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

  const handleSendToSplits = useCallback(
    (payload: SplitTransferPayload) => {
      setPendingSplitTransfer(payload);
      setActiveTab("splits");
      notify(
        config.language === "es"
          ? "Datos de auditoría enviados a Splits."
          : "Audit data sent to Splits.",
      );
    },
    [config.language, notify],
  );

  const handleConsumeTransfer = useCallback(() => {
    setPendingSplitTransfer(null);
  }, []);

  const activeServer = activeProfile?.server ?? config.active_server;

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#090A0D] text-[#F4F4F5]">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        language={config.language}
        onChangeLanguage={handleChangeLanguage}
        activeServer={activeServer}
        activeProfile={activeProfile}
      />

      <main className="relative flex-1 overflow-y-auto bg-[#090A0D] px-6 py-6 lg:px-8">
        <div className="mx-auto max-w-[1320px]">
          {activeTab === "audit" && (
            <AuditView
              language={config.language}
              activeProfile={activeProfile}
              onSendToSplits={handleSendToSplits}
              onNotify={notify}
            />
          )}
          {activeTab === "splits" && (
            <SplitsView
              language={config.language}
              activeProfile={activeProfile}
              incomingTransfer={pendingSplitTransfer}
              onConsumeTransfer={handleConsumeTransfer}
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
          {activeTab === "guild" && (
            <GuildHubView
              language={config.language}
              profiles={profiles}
              activeProfile={activeProfile}
              onProfileSaved={handleProfileSaved}
              onSelectProfile={handleSelectProfile}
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
            <SettingsView
              config={config}
              onChangeLanguage={handleChangeLanguage}
              onSaveConfig={handleSaveConfig}
              onNotify={notify}
            />
          )}
        </div>

        {toast && (
          <div className="fixed right-6 bottom-6 z-50 rounded-md border border-white/[0.15] bg-[#111318]/95 px-4 py-2.5 text-xs font-medium text-zinc-100 shadow-2xl backdrop-blur">
            {toast}
          </div>
        )}
      </main>
    </div>
  );
}
