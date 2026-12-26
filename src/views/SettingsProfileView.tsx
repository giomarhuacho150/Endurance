import { useEffect, useState } from "react";
import {
  Download,
  Plus,
  RefreshCw,
  Save,
  Search,
  Upload,
  Users,
} from "lucide-react";
import { roleLabel, serverLabel, TEXT } from "../lib/i18n";
import { api, copyToClipboard, downloadTextFile } from "../lib/tauri";
import type {
  AlbionServer,
  FineDestination,
  GuildProfile,
  GuildSearchHit,
  Language,
} from "../types/whiteledger";

interface SettingsProfileViewProps {
  language: Language;
  profiles: GuildProfile[];
  activeProfile: GuildProfile | null;
  onProfileSaved: (profile: GuildProfile) => Promise<void>;
  onSelectProfile: (profileId: string) => Promise<void>;
  onNotify: (msg: string) => void;
}

export function SettingsProfileView({
  language,
  profiles,
  activeProfile,
  onProfileSaved,
  onSelectProfile,
  onNotify,
}: SettingsProfileViewProps) {
  const t = TEXT[language];
  const [draft, setDraft] = useState<GuildProfile | null>(activeProfile);
  const [rosterText, setRosterText] = useState(
    activeProfile?.members.join("\n") ?? "",
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<GuildSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [importJsonText, setImportJsonText] = useState("");
  const [showImportBox, setShowImportBox] = useState(false);

  useEffect(() => {
    if (activeProfile) {
      setDraft(activeProfile);
      setRosterText(activeProfile.members.join("\n"));
    }
  }, [activeProfile]);

  if (!draft) return null;

  async function handleSave() {
    if (!draft) return;
    try {
      const parsedMembers = await api.parseGuildMembers(rosterText);
      const updated: GuildProfile = {
        ...draft,
        members: parsedMembers.map((m) => m.name),
      };
      const saved = await api.saveGuildProfile(updated, true);
      await onProfileSaved(saved);
      onNotify(
        language === "es"
          ? `Perfil "${saved.name}" guardado en SQLite.`
          : `Profile "${saved.name}" saved to SQLite.`,
      );
    } catch (err) {
      onNotify(String(err));
    }
  }

  async function handleExportJson() {
    if (!draft) return;
    try {
      const json = await api.exportGuildProfileJson(draft);
      await copyToClipboard(json);
      downloadTextFile(
        json,
        `whiteledger-profile-${draft.name.toLowerCase().replace(/\s+/g, "-")}.json`,
        "application/json",
      );
      onNotify(
        language === "es"
          ? "Perfil exportado a JSON y copiado al portapapeles."
          : "Profile exported to JSON and copied to clipboard.",
      );
    } catch (err) {
      onNotify(String(err));
    }
  }

  async function handleImportJson() {
    if (!importJsonText.trim()) return;
    try {
      const imported = await api.importGuildProfileJson(importJsonText, true);
      await onProfileSaved(imported);
      setShowImportBox(false);
      setImportJsonText("");
      onNotify(
        language === "es"
          ? `Perfil "${imported.name}" importado y activado.`
          : `Profile "${imported.name}" imported and activated.`,
      );
    } catch (err) {
      onNotify(String(err));
    }
  }

  async function handleSearchGuild() {
    if (!draft || !searchQuery.trim()) return;
    setSearching(true);
    try {
      const hits = await api.searchKillboardGuilds(draft.server, searchQuery);
      setSearchHits(hits);
    } catch (err) {
      onNotify(String(err));
    } finally {
      setSearching(false);
    }
  }

  async function handleSyncRoster() {
    if (!draft?.guild_id) return;
    try {
      const members = await api.fetchKillboardGuildMembers(
        draft.server,
        draft.guild_id,
      );
      setRosterText(members.join("\n"));
      setDraft({ ...draft, members });
      onNotify(
        language === "es"
          ? `${members.length} miembros sincronizados desde Killboard.`
          : `${members.length} members synced from Killboard.`,
      );
    } catch (err) {
      onNotify(String(err));
    }
  }

  function createNewProfile() {
    if (!draft) return;
    const next: GuildProfile = {
      ...draft,
      id: `guild-${Date.now()}`,
      name: language === "es" ? "Nuevo Gremio" : "New Guild",
      guild_id: null,
      alliance_tag: null,
      members: [],
    };
    setDraft(next);
    setRosterText("");
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-zinc-100">
            {t.settingsTitle}
          </h2>
          <p className="mt-1 text-sm text-zinc-400">{t.settingsSubtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={activeProfile?.id ?? ""}
            onChange={(e) => onSelectProfile(e.target.value)}
            className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100"
          >
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.server.toUpperCase()})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={createNewProfile}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
          >
            <Plus className="h-3.5 w-3.5" />
            {t.newProfileBtn}
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:border-amber-500/50"
          >
            <Download className="h-3.5 w-3.5" />
            {t.exportProfileBtn}
          </button>
          <button
            type="button"
            onClick={() => setShowImportBox((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:border-amber-500/50"
          >
            <Upload className="h-3.5 w-3.5" />
            {t.importProfileBtn}
          </button>
        </div>
      </div>

      {showImportBox && (
        <section className="space-y-3 rounded-xl border border-amber-500/30 bg-zinc-900/80 p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-amber-200">
              {t.importProfileBtn}
            </span>
            <label className="cursor-pointer rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-300 hover:bg-zinc-800">
              {language === "es" ? "Subir archivo .json" : "Upload .json file"}
              <input
                type="file"
                accept=".json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) f.text().then(setImportJsonText);
                }}
              />
            </label>
          </div>
          <textarea
            value={importJsonText}
            onChange={(e) => setImportJsonText(e.target.value)}
            rows={5}
            placeholder='{"schema_version": 1, "name": "My Guild", ...}'
            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-xs text-zinc-200"
          />
          <button
            type="button"
            onClick={handleImportJson}
            className="rounded-lg bg-amber-500 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400"
          >
            {language === "es" ? "Validar e Importar" : "Validate & Import"}
          </button>
        </section>
      )}

      {/* Guild Identity & Server */}
      <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
        <h3 className="text-sm font-semibold text-zinc-100">
          {t.guildIdentity}
        </h3>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          <div>
            <label className="mb-1 block text-xs text-zinc-400">
              {t.guildNameLabel}
            </label>
            <input
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">
              {t.guildIdLabel}
            </label>
            <input
              value={draft.guild_id ?? ""}
              onChange={(e) =>
                setDraft({ ...draft, guild_id: e.target.value || null })
              }
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-sm text-zinc-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">
              {language === "es" ? "Servidor" : "Server"}
            </label>
            <select
              value={draft.server}
              onChange={(e) =>
                setDraft({ ...draft, server: e.target.value as AlbionServer })
              }
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
            >
              {(["americas", "europe", "asia"] as AlbionServer[]).map((srv) => (
                <option key={srv} value={srv}>
                  {serverLabel(srv, language)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">
              {language === "es" ? "Alianza" : "Alliance Tag"}
            </label>
            <input
              value={draft.alliance_tag ?? ""}
              onChange={(e) =>
                setDraft({ ...draft, alliance_tag: e.target.value || null })
              }
              placeholder="[ALLY]"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
            />
          </div>
        </div>

        {/* Killboard Guild Lookup */}
        <div className="flex flex-wrap items-center gap-2 border-t border-zinc-800 pt-3">
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              language === "es"
                ? "Buscar gremio en Killboard pública..."
                : "Search guild on public Killboard..."
            }
            className="w-64 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100"
          />
          <button
            type="button"
            disabled={searching}
            onClick={handleSearchGuild}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs text-zinc-200 hover:bg-zinc-700"
          >
            {searching ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Search className="h-3.5 w-3.5" />
            )}
            {t.searchKillboardGuild}
          </button>
          {draft.guild_id && (
            <button
              type="button"
              onClick={handleSyncRoster}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-200 hover:bg-emerald-500/20"
            >
              <Users className="h-3.5 w-3.5" />
              {t.syncRosterKillboard}
            </button>
          )}
        </div>

        {searchHits.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {searchHits.slice(0, 6).map((hit) => (
              <button
                key={hit.id}
                type="button"
                onClick={() => {
                  setDraft({
                    ...draft,
                    name: hit.name,
                    guild_id: hit.id,
                    alliance_tag: hit.alliance_name,
                  });
                  setSearchHits([]);
                }}
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-left text-xs text-zinc-200 hover:border-amber-500/50"
              >
                <div className="font-medium">{hit.name}</div>
                <div className="font-mono text-[10px] text-zinc-500">
                  {hit.id}
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Economy & Regear Rules */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
          <h3 className="text-sm font-semibold text-zinc-100">
            {t.economyRulesTitle}
          </h3>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                {t.guildTaxPct}
              </label>
              <input
                type="number"
                min={0}
                max={100}
                step={0.5}
                value={draft.economy.default_guild_tax_bps / 100}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    economy: {
                      ...draft.economy,
                      default_guild_tax_bps: Math.round(
                        (Number(e.target.value) || 0) * 100,
                      ),
                    },
                  })
                }
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm tabular-nums text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                {t.tabDiscountPct}
              </label>
              <input
                type="number"
                min={0}
                max={100}
                step={1}
                value={draft.economy.tab_discount_bps / 100}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    economy: {
                      ...draft.economy,
                      tab_discount_bps: Math.round(
                        (Number(e.target.value) || 0) * 100,
                      ),
                    },
                  })
                }
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm tabular-nums text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                {language === "es"
                  ? "Pago fijo Scout (silver)"
                  : "Default Scout Fixed Pay"}
              </label>
              <input
                type="number"
                min={0}
                step={100000}
                value={draft.economy.default_scout_fixed_pay}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    economy: {
                      ...draft.economy,
                      default_scout_fixed_pay: Math.max(
                        0,
                        Math.trunc(Number(e.target.value) || 0),
                      ),
                    },
                  })
                }
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm tabular-nums text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                {t.fineDestLabel}
              </label>
              <select
                value={draft.economy.default_fine_destination}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    economy: {
                      ...draft.economy,
                      default_fine_destination: e.target
                        .value as FineDestination,
                    },
                  })
                }
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
              >
                <option value="guild_fund">{t.fineDestGuild}</option>
                <option value="redistribute_to_party">{t.fineDestParty}</option>
              </select>
            </div>
          </div>
        </section>

        <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
          <h3 className="text-sm font-semibold text-zinc-100">
            {t.regearRulesTitle}
          </h3>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                {t.assistThresholdLabel}
              </label>
              <input
                type="number"
                min={1}
                max={50}
                value={draft.regear.cta_min_assists}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    regear: {
                      ...draft.regear,
                      cta_min_assists: Math.max(1, Number(e.target.value) || 1),
                    },
                  })
                }
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm tabular-nums text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                Min IP (CTA)
              </label>
              <input
                type="number"
                min={0}
                step={50}
                value={draft.regear.min_item_power}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    regear: {
                      ...draft.regear,
                      min_item_power: Math.max(0, Number(e.target.value) || 0),
                    },
                  })
                }
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm tabular-nums text-zinc-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {["tank", "healer", "support", "melee_dps", "ranged_dps", "battlemount"].map(
              (roleKey) => (
                <div key={roleKey}>
                  <label className="mb-1 block text-[11px] text-zinc-400">
                    {roleLabel(roleKey, language)}
                  </label>
                  <input
                    type="number"
                    min={0}
                    step={50000}
                    value={draft.regear.role_allowances[roleKey] ?? 0}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        regear: {
                          ...draft.regear,
                          role_allowances: {
                            ...draft.regear.role_allowances,
                            [roleKey]: Math.max(
                              0,
                              Math.trunc(Number(e.target.value) || 0),
                            ),
                          },
                        },
                      })
                    }
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs tabular-nums text-amber-200"
                  />
                </div>
              ),
            )}
          </div>
        </section>
      </div>

      {/* Guild Members Roster */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-zinc-100">
            {t.rosterTitle}
          </h3>
          <span className="text-xs text-zinc-500">
            {rosterText
              .split("\n")
              .map((l) => l.trim())
              .filter(Boolean).length}{" "}
            {language === "es" ? "líneas" : "lines"}
          </span>
        </div>
        <textarea
          value={rosterText}
          onChange={(e) => setRosterText(e.target.value)}
          rows={5}
          placeholder="CallerRex&#10;TankIron&#10;HealLuna&#10;ScoutEye"
          className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs text-zinc-200"
        />

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={handleSave}
            className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-5 py-2.5 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400"
          >
            <Save className="h-4 w-4" />
            {t.saveProfileBtn}
          </button>
        </div>
      </section>
    </div>
  );
}
