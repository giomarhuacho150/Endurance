import { useEffect, useMemo, useState } from "react";
import {
  ClipboardCopy,
  Download,
  Plus,
  RefreshCw,
  Save,
  Search,
  Upload,
  Users,
} from "lucide-react";
import { Panel } from "../components/ui";
import { formatSilver, roleLabel, serverLabel, TEXT } from "../lib/i18n";
import { api, copyToClipboard, downloadTextFile } from "../lib/tauri";
import type {
  AlbionServer,
  FineDestination,
  GuildProfile,
  GuildSearchHit,
  Language,
} from "../types/pandora";

interface GuildHubViewProps {
  language: Language;
  profiles: GuildProfile[];
  activeProfile: GuildProfile | null;
  onProfileSaved: (profile: GuildProfile) => Promise<void>;
  onSelectProfile: (profileId: string) => Promise<void>;
  onNotify: (msg: string) => void;
}

export function GuildHubView({
  language,
  profiles,
  activeProfile,
  onProfileSaved,
  onSelectProfile,
  onNotify,
}: GuildHubViewProps) {
  const t = TEXT[language];
  const [draft, setDraft] = useState<GuildProfile | null>(activeProfile);
  const [rosterText, setRosterText] = useState(
    activeProfile?.members.join("\n") ?? "",
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<GuildSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [importJsonText, setImportJsonText] = useState("");

  useEffect(() => {
    if (activeProfile) {
      setDraft(activeProfile);
      setRosterText(activeProfile.members.join("\n"));
    }
  }, [activeProfile]);

  const discordTemplates = useMemo(() => {
    const guildTitle = draft?.name || "Guild";
    const taxPct = ((draft?.economy.default_guild_tax_bps ?? 1000) / 100).toFixed(1);
    const tabPct = ((draft?.economy.tab_discount_bps ?? 2000) / 100).toFixed(0);
    const scoutPay = formatSilver(
      draft?.economy.default_scout_fixed_pay ?? 1_500_000,
      language,
    );
    const minIp = draft?.regear.min_item_power ?? 1300;
    const minAssists = draft?.regear.cta_min_assists ?? 5;

    if (language === "es") {
      return [
        {
          id: "split_rules",
          label: "Reglas de Split",
          body: `## ${guildTitle} — Reglas de Loot Split\n- Impuesto del gremio: **${taxPct}%**\n- Descuento estándar de tab: **-${tabPct}%**\n- Pago fijo de Scout: **${scoutPay} silver**`,
        },
        {
          id: "cta_regear",
          label: "Aviso de Regear CTA",
          body: `## ${guildTitle} — Regears CTA\n- IP mínimo requerido: **${minIp} IP**\n- Umbral de combate CTA: **${minAssists}+ ayudas**`,
        },
      ];
    }

    return [
      {
        id: "split_rules",
        label: "Split Rules",
        body: `## ${guildTitle} — Loot Split Policy\n- Guild tax: **${taxPct}%**\n- Standard tab discount: **-${tabPct}%**\n- Fixed Scout pay: **${scoutPay} silver**`,
      },
      {
        id: "cta_regear",
        label: "CTA Regear Notice",
        body: `## ${guildTitle} — CTA Regear Requirements\n- Minimum IP: **${minIp} IP**\n- CTA assist threshold: **${minAssists}+ assists**`,
      },
    ];
  }, [draft, language]);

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
          ? `Perfil "${saved.name}" guardado.`
          : `Profile "${saved.name}" saved.`,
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
        `pandora-profile-${draft.name.toLowerCase().replace(/\s+/g, "-")}.json`,
        "application/json",
      );
      onNotify(
        language === "es"
          ? "Perfil exportado y copiado."
          : "Profile exported and copied.",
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
      setImportJsonText("");
      onNotify(
        language === "es"
          ? `Perfil "${imported.name}" importado.`
          : `Profile "${imported.name}" imported.`,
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
          ? `${members.length} miembros sincronizados.`
          : `${members.length} members synced.`,
      );
    } catch (err) {
      onNotify(String(err));
    }
  }

  function createNewProfile() {
    if (!draft) return;
    setDraft({
      ...draft,
      id: `guild-${Date.now()}`,
      name: language === "es" ? "Nuevo Gremio" : "New Guild",
      guild_id: null,
      alliance_tag: null,
      members: [],
    });
    setRosterText("");
  }

  return (
    <div className="space-y-5">
      {/* Profile Selector & Identity */}
      <Panel className="space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-[15.5px] font-semibold text-[#FAFAFA]">
            {t.guildIdentity}
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={activeProfile?.id ?? ""}
              onChange={(e) => void onSelectProfile(e.target.value)}
              className="wl-input rounded-lg px-3 py-1.5 text-[13px]"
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
              className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px]"
            >
              <Plus className="h-3.5 w-3.5" />
              {t.newProfileBtn}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-4">
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
              {t.guildNameLabel}
            </label>
            <input
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              className="wl-input w-full rounded-lg px-3 py-2 text-[13.5px]"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
              {t.guildIdLabel}
            </label>
            <input
              value={draft.guild_id ?? ""}
              onChange={(e) =>
                setDraft({ ...draft, guild_id: e.target.value || null })
              }
              className="wl-input code-mono w-full rounded-lg px-3 py-2 text-[13px]"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
              {language === "es" ? "Servidor" : "Server"}
            </label>
            <select
              value={draft.server}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  server: e.target.value as AlbionServer,
                })
              }
              className="wl-input w-full rounded-lg px-3 py-2 text-[13.5px]"
            >
              {(["americas", "europe", "asia"] as AlbionServer[]).map((srv) => (
                <option key={srv} value={srv}>
                  {serverLabel(srv, language)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
              {language === "es" ? "Alianza" : "Alliance"}
            </label>
            <input
              value={draft.alliance_tag ?? ""}
              onChange={(e) =>
                setDraft({ ...draft, alliance_tag: e.target.value || null })
              }
              placeholder="[ALLY]"
              className="wl-input w-full rounded-lg px-3 py-2 text-[13.5px]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.07] pt-3.5">
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleSearchGuild();
              }
            }}
            placeholder={
              language === "es"
                ? "Buscar gremio..."
                : "Search guild..."
            }
            className="wl-input w-64 rounded-lg px-3 py-1.5 text-[13px]"
          />
          <button
            type="button"
            disabled={searching}
            onClick={() => void handleSearchGuild()}
            className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px]"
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
              onClick={() => void handleSyncRoster()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#34D399]/30 bg-[#34D399]/10 px-3 py-1.5 text-[13px] font-medium text-[#34D399] transition-colors hover:bg-[#34D399]/20"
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
                className="rounded-lg border border-white/[0.08] bg-[#17171A] px-3 py-1.5 text-left text-[13px] text-[#FAFAFA] hover:border-white/[0.2]"
              >
                <div className="font-semibold">{hit.name}</div>
                <div className="code-mono text-[11px] text-[#8E8E93]">
                  {hit.id}
                </div>
              </button>
            ))}
          </div>
        )}
      </Panel>

      {/* Economy & Regear Defaults */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Panel className="space-y-4 p-5">
          <h3 className="text-[15.5px] font-semibold text-[#FAFAFA]">
            {t.economyRulesTitle}
          </h3>
          <div className="grid grid-cols-2 gap-3.5">
            <div>
              <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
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
                className="wl-input tabular-nums w-full rounded-lg px-3 py-2 text-[13px]"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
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
                className="wl-input tabular-nums w-full rounded-lg px-3 py-2 text-[13px]"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
                {language === "es"
                  ? "Pago fijo Scout (silver)"
                  : "Default Scout Pay"}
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
                className="wl-input tabular-nums w-full rounded-lg px-3 py-2 text-[13px] text-[#E2B866]"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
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
                className="wl-input w-full rounded-lg px-3 py-2 text-[13px]"
              >
                <option value="guild_fund">{t.fineDestGuild}</option>
                <option value="redistribute_to_party">{t.fineDestParty}</option>
              </select>
            </div>
          </div>
        </Panel>

        <Panel className="space-y-4 p-5">
          <h3 className="text-[15.5px] font-semibold text-[#FAFAFA]">
            {t.regearRulesTitle}
          </h3>
          <div className="grid grid-cols-2 gap-3.5">
            <div>
              <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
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
                className="wl-input tabular-nums w-full rounded-lg px-3 py-2 text-[13px]"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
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
                className="wl-input tabular-nums w-full rounded-lg px-3 py-2 text-[13px]"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {[
              "tank",
              "healer",
              "support",
              "melee_dps",
              "ranged_dps",
              "battlemount",
            ].map((roleKey) => (
              <div key={roleKey}>
                <label className="mb-1 block text-[11.5px] font-medium text-[#8E8E93]">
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
                  className="wl-input tabular-nums w-full rounded-lg px-2.5 py-1.5 text-[13px]"
                />
              </div>
            ))}
          </div>
        </Panel>
      </div>

      {/* Roster + Save */}
      <Panel className="p-5">
        <div className="mb-2.5 flex items-center justify-between">
          <h3 className="text-[15.5px] font-semibold text-[#FAFAFA]">
            {t.rosterTitle}
          </h3>
          <span className="tabular-nums text-[12px] text-[#8E8E93]">
            {
              rosterText
                .split("\n")
                .map((l) => l.trim())
                .filter(Boolean).length
            }{" "}
            {language === "es" ? "miembros" : "members"}
          </span>
        </div>
        <textarea
          value={rosterText}
          onChange={(e) => setRosterText(e.target.value)}
          rows={4}
          className="wl-input w-full rounded-lg p-3 text-[13px] leading-relaxed"
        />
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {discordTemplates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={async () => {
                  await copyToClipboard(tpl.body);
                  onNotify(t.copied);
                }}
                className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px]"
              >
                <ClipboardCopy className="h-3.5 w-3.5" />
                {tpl.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void handleExportJson()}
              className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px]"
            >
              <Download className="h-3.5 w-3.5" />
              {t.exportProfileBtn}
            </button>
            <label className="wl-btn-secondary inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px]">
              <Upload className="h-3.5 w-3.5" />
              {t.importProfileBtn}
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

          <button
            type="button"
            onClick={() => void handleSave()}
            className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13.5px]"
          >
            <Save className="h-3.5 w-3.5" />
            {t.saveProfileBtn}
          </button>
        </div>

        {importJsonText && (
          <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-white/[0.07] bg-[#08080A] px-3.5 py-2.5">
            <span className="truncate text-[12.5px] text-[#8E8E93]">
              {language === "es"
                ? "Archivo listo."
                : "File ready."}
            </span>
            <button
              type="button"
              onClick={() => void handleImportJson()}
              className="wl-btn-primary rounded-lg px-3.5 py-1.5 text-[12.5px]"
            >
              {language === "es" ? "Aplicar perfil" : "Apply profile"}
            </button>
          </div>
        )}
      </Panel>
    </div>
  );
}
