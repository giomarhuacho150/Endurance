import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileJson,
  RefreshCw,
  Search,
  Shield,
  X,
} from "lucide-react";
import { KpiCard, PageHeader, Panel } from "../components/ui";
import { formatSilver, roleLabel, serverLabel, TEXT } from "../lib/i18n";
import { api } from "../lib/tauri";
import type {
  AlbionServer,
  GuildProfile,
  GuildSearchHit,
  Language,
  RegearReviewRecord,
  RegearStatus,
} from "../types/pandora";

interface RegearsViewProps {
  language: Language;
  activeProfile: GuildProfile | null;
  defaultServer: AlbionServer;
  onNotify: (msg: string) => void;
}

const ROLE_OPTIONS = [
  "all",
  "tank",
  "healer",
  "support",
  "melee_dps",
  "ranged_dps",
  "battlemount",
  "unknown",
] as const;

type UtcPresetKey = "2h" | "6h" | "24h" | "7d";

const UTC_PRESETS: { key: UtcPresetKey; hours: number }[] = [
  { key: "2h", hours: 2 },
  { key: "6h", hours: 6 },
  { key: "24h", hours: 24 },
  { key: "7d", hours: 24 * 7 },
];

function computeUtcWindow(hours: number): { start: string; end: string } {
  const now = Date.now();
  const end = new Date(now).toISOString().slice(0, 16);
  const start = new Date(now - hours * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 16);
  return { start, end };
}

export function RegearsView({
  language,
  activeProfile,
  defaultServer,
  onNotify,
}: RegearsViewProps) {
  const t = TEXT[language];
  const [server, setServer] = useState<AlbionServer>(defaultServer);
  const [guildId, setGuildId] = useState(activeProfile?.guild_id ?? "");
  const [guildName, setGuildName] = useState(
    activeProfile?.guild_id ? activeProfile.name : "",
  );
  const [guildSearchQuery, setGuildSearchQuery] = useState("");
  const [guildSearchHits, setGuildSearchHits] = useState<GuildSearchHit[]>([]);
  const [guildSearching, setGuildSearching] = useState(false);
  const [guildSearchDone, setGuildSearchDone] = useState(false);

  const initialWindow = useMemo(() => computeUtcWindow(6), []);
  const [activePreset, setActivePreset] = useState<UtcPresetKey | null>("6h");
  const [startUtc, setStartUtc] = useState(initialWindow.start);
  const [endUtc, setEndUtc] = useState(initialWindow.end);

  const [assistThreshold, setAssistThreshold] = useState<number>(
    activeProfile?.regear.cta_min_assists ?? 5,
  );
  const [reviews, setReviews] = useState<RegearReviewRecord[]>([]);
  const [roleFilter, setRoleFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | RegearStatus>("all");
  const [loading, setLoading] = useState(false);
  const [warning, setWarning] = useState<string | null>(null);
  const [showOfflineImport, setShowOfflineImport] = useState(false);
  const [offlineJson, setOfflineJson] = useState("");

  useEffect(() => {
    setServer(defaultServer);
    if (activeProfile) {
      const validId = activeProfile.guild_id?.trim() ?? "";
      setGuildId(validId);
      setGuildName(validId ? activeProfile.name : "");
      setAssistThreshold(activeProfile.regear.cta_min_assists);
    }
  }, [defaultServer, activeProfile]);

  useEffect(() => {
    api
      .listRegearReviews(server, 200)
      .then(setReviews)
      .catch(() => setReviews([]));
  }, [server]);

  function applyUtcPreset(preset: { key: UtcPresetKey; hours: number }) {
    const { start, end } = computeUtcWindow(preset.hours);
    setStartUtc(start);
    setEndUtc(end);
    setActivePreset(preset.key);
  }

  async function handleSearchGuilds() {
    const q = guildSearchQuery.trim();
    if (!q) return;
    setGuildSearching(true);
    setGuildSearchDone(false);
    try {
      const hits = await api.searchKillboardGuilds(server, q);
      setGuildSearchHits(hits);
      setGuildSearchDone(true);
    } catch (err) {
      onNotify(String(err));
      setGuildSearchHits([]);
    } finally {
      setGuildSearching(false);
    }
  }

  function selectGuildHit(hit: GuildSearchHit) {
    setGuildId(hit.id);
    setGuildName(hit.name);
    setGuildSearchQuery("");
    setGuildSearchHits([]);
    setGuildSearchDone(false);
    setWarning(null);
    onNotify(
      language === "es"
        ? `Gremio seleccionado: ${hit.name}`
        : `Guild selected: ${hit.name}`,
    );
  }

  function clearSelectedGuild() {
    setGuildId("");
    setGuildName("");
  }

  const hasValidGuildId = guildId.trim().length > 0;

  async function handleFetchKillboard() {
    if (!hasValidGuildId) {
      onNotify(t.noGuildSelectedHelper);
      return;
    }
    setLoading(true);
    setWarning(null);
    try {
      const resp = await api.fetchCtaRegears({
        server,
        guild_id: guildId.trim(),
        guild_name: guildName.trim() || null,
        start_utc: startUtc.trim() || null,
        end_utc: endUtc.trim() || null,
        assist_threshold: Math.max(1, assistThreshold),
      });
      setReviews(resp.reviews);
      setWarning(resp.warning);
      onNotify(
        language === "es"
          ? `${resp.matched_deaths} bajas cargadas.`
          : `${resp.matched_deaths} deaths loaded.`,
      );
    } catch (err) {
      onNotify(String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleOfflineImport() {
    if (!offlineJson.trim()) return;
    try {
      const resp = await api.importRegearsJson({
        server,
        raw_json: offlineJson,
        guild_id: guildId.trim() || null,
        guild_name: guildName.trim() || null,
        start_utc: null,
        end_utc: null,
        assist_threshold: Math.max(1, assistThreshold),
      });
      setReviews(resp.reviews);
      setShowOfflineImport(false);
      setOfflineJson("");
      onNotify(
        language === "es"
          ? `Importadas ${resp.matched_deaths} muertes.`
          : `Imported ${resp.matched_deaths} deaths.`,
      );
    } catch (err) {
      onNotify(String(err));
    }
  }

  async function updateReview(
    rec: RegearReviewRecord,
    patch: Partial<
      Pick<
        RegearReviewRecord,
        "status" | "reviewer_notes" | "estimated_regear_silver"
      >
    >,
  ) {
    const updated = { ...rec, ...patch };
    setReviews((prev) =>
      prev.map((r) => (r.kill_event_id === rec.kill_event_id ? updated : r)),
    );
    try {
      await api.updateRegearReview({
        kill_event_id: updated.kill_event_id,
        status: updated.status,
        reviewer_notes: updated.reviewer_notes,
        estimated_regear_silver: updated.estimated_regear_silver,
      });
    } catch (err) {
      onNotify(String(err));
    }
  }

  const filtered = useMemo(() => {
    return reviews.filter((r) => {
      if (roleFilter !== "all" && r.detected_role !== roleFilter) return false;
      if (statusFilter !== "all" && r.status !== statusFilter) return false;
      return true;
    });
  }, [reviews, roleFilter, statusFilter]);

  const kpis = useMemo(() => {
    let gankAlerts = 0;
    let ctaValid = 0;
    let pending = 0;
    let approved = 0;
    let paid = 0;
    let totalEstSilver = 0;
    let approvedSilver = 0;
    for (const r of reviews) {
      if (r.is_gank_alert) gankAlerts += 1;
      else ctaValid += 1;
      if (r.status === "pending") pending += 1;
      if (r.status !== "rejected") {
        totalEstSilver += r.estimated_regear_silver;
      }
      if (r.status === "approved") {
        approved += 1;
        approvedSilver += r.estimated_regear_silver;
      }
      if (r.status === "paid") {
        paid += 1;
        approvedSilver += r.estimated_regear_silver;
      }
    }
    return {
      gankAlerts,
      ctaValid,
      pending,
      approved,
      paid,
      totalEstSilver,
      approvedSilver,
    };
  }, [reviews]);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t.regearsTitle}
        actions={
          <button
            type="button"
            onClick={() => setShowOfflineImport((v) => !v)}
            className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-[13px]"
          >
            <FileJson className="h-3.5 w-3.5 text-[#8E8E93]" />
            {t.importKillboardJsonBtn}
          </button>
        }
      />

      {/* Guild Search & UTC Query Panel */}
      <Panel className="space-y-4 p-5">
        <div className="space-y-3 border-b border-white/[0.07] pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={server}
              onChange={(e) => {
                setServer(e.target.value as AlbionServer);
                setGuildSearchHits([]);
                setGuildSearchDone(false);
              }}
              className="wl-input rounded-lg px-3 py-2 text-[13.5px]"
            >
              {(["americas", "europe", "asia"] as AlbionServer[]).map((srv) => (
                <option key={srv} value={srv}>
                  {serverLabel(srv, language)}
                </option>
              ))}
            </select>

            <div className="relative min-w-60 flex-1">
              <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[#8E8E93]" />
              <input
                value={guildSearchQuery}
                onChange={(e) => setGuildSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleSearchGuilds();
                  }
                }}
                placeholder={t.guildSearchPlaceholder}
                className="wl-input w-full rounded-lg py-2 pr-3 pl-9 text-[13.5px]"
              />
            </div>

            <button
              type="button"
              disabled={guildSearching || !guildSearchQuery.trim()}
              onClick={() => void handleSearchGuilds()}
              className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13.5px]"
            >
              {guildSearching ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Search className="h-3.5 w-3.5" />
              )}
              {t.searchGuildBtn}
            </button>

            {hasValidGuildId && (
              <div className="inline-flex items-center gap-2 rounded-lg border border-[#34D399]/30 bg-[#34D399]/10 px-3 py-1.5 text-[12.5px] font-medium text-[#34D399]">
                <Shield className="h-3.5 w-3.5" />
                <span className="font-semibold">{guildName || guildId}</span>
                <button
                  type="button"
                  onClick={clearSelectedGuild}
                  className="opacity-75 hover:opacity-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          {guildSearchHits.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-1">
              {guildSearchHits.slice(0, 8).map((hit) => (
                <button
                  key={hit.id}
                  type="button"
                  onClick={() => selectGuildHit(hit)}
                  className="rounded-lg border border-white/[0.08] bg-[#17171A] px-3 py-2 text-left text-[13px] text-[#FAFAFA] transition-colors hover:border-white/[0.2]"
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    <span>{hit.name}</span>
                    {hit.alliance_name && (
                      <span className="text-[11.5px] text-[#8E8E93]">
                        [{hit.alliance_name}]
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-[#8E8E93]">
                    {hit.kill_fame > 0 && (
                      <span className="tabular-nums">
                        {formatSilver(hit.kill_fame, language)} Fame
                      </span>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}

          {guildSearchDone && guildSearchHits.length === 0 && (
            <div className="text-[13px] text-[#8E8E93]">
              {language === "es"
                ? `No se encontraron gremios en ${serverLabel(server, language)}.`
                : `No guilds found on ${serverLabel(server, language)}.`}
            </div>
          )}
        </div>

        {/* UTC Window & Query */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 inline-flex items-center gap-1.5 text-[12px] font-medium text-[#8E8E93]">
              <Clock className="h-3.5 w-3.5" />
              {t.utcPresetsLabel}
            </span>
            {UTC_PRESETS.map((preset) => (
              <button
                key={preset.key}
                type="button"
                onClick={() => applyUtcPreset(preset)}
                className={`tabular-nums rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                  activePreset === preset.key
                    ? "bg-[#FAFAFA] text-[#08080A] font-semibold"
                    : "border border-white/[0.07] bg-[#17171A] text-[#8E8E93] hover:text-[#FAFAFA]"
                }`}
              >
                {preset.key}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={loading || !hasValidGuildId}
            onClick={() => void handleFetchKillboard()}
            className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13.5px]"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
            />
            {t.fetchKillboardBtn}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
              {t.utcStartLabel}
            </label>
            <input
              type="datetime-local"
              value={startUtc}
              onChange={(e) => {
                setStartUtc(e.target.value);
                setActivePreset(null);
              }}
              className="wl-input tabular-nums w-full rounded-lg px-3 py-1.5 text-[13px]"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
              {t.utcEndLabel}
            </label>
            <input
              type="datetime-local"
              value={endUtc}
              onChange={(e) => {
                setEndUtc(e.target.value);
                setActivePreset(null);
              }}
              className="wl-input tabular-nums w-full rounded-lg px-3 py-1.5 text-[13px]"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-[#8E8E93]">
              {t.assistThresholdLabel}
            </label>
            <input
              type="number"
              min={1}
              max={50}
              value={assistThreshold}
              onChange={(e) => setAssistThreshold(Number(e.target.value) || 1)}
              className="wl-input tabular-nums w-full rounded-lg px-3 py-1.5 text-[13px]"
            />
          </div>
        </div>

        {warning && (
          <div className="rounded-lg border border-[#F87171]/30 bg-[#F87171]/10 px-3.5 py-2 text-[13px] text-[#F87171]">
            {warning}
          </div>
        )}

        {showOfflineImport && (
          <div className="space-y-3 border-t border-white/[0.07] pt-4">
            <textarea
              value={offlineJson}
              onChange={(e) => setOfflineJson(e.target.value)}
              rows={4}
              placeholder={
                language === "es"
                  ? "Pega aquí los datos de bajas..."
                  : "Paste death records here..."
              }
              className="wl-input code-mono w-full rounded-lg p-3 text-[12px]"
            />
            <button
              type="button"
              onClick={() => void handleOfflineImport()}
              className="wl-btn-primary rounded-lg px-4 py-1.5 text-[13px]"
            >
              {language === "es" ? "Importar muertes" : "Import deaths"}
            </button>
          </div>
        )}
      </Panel>

      {/* Results */}
      {reviews.length > 0 && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <KpiCard
              label={language === "es" ? "Muertes totales" : "Total deaths"}
              value={String(reviews.length)}
              sub={`${kpis.pending} ${t.statusPending.toLowerCase()}`}
            />
            <KpiCard
              label={t.ctaVerifiedTag}
              value={String(kpis.ctaValid)}
              sub={`${Math.round((kpis.ctaValid / reviews.length) * 100)}%`}
              tone="emerald"
            />
            <KpiCard
              label={t.gankAlertTag}
              value={String(kpis.gankAlerts)}
              sub={`< ${assistThreshold} ${language === "es" ? "ayudas" : "assists"}`}
              tone={kpis.gankAlerts > 0 ? "rose" : "neutral"}
            />
            <KpiCard
              label={`${t.statusApproved} / ${t.statusPaid}`}
              value={`${kpis.approved} / ${kpis.paid}`}
              sub={`${formatSilver(kpis.approvedSilver, language)} silver`}
              tone="emerald"
            />
            <KpiCard
              label={t.kpiEstRegearCost}
              value={formatSilver(kpis.totalEstSilver, language)}
              sub="silver"
              tone="gold"
            />
          </div>

          <Panel className="p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3.5">
              <div className="flex flex-wrap gap-1.5">
                {ROLE_OPTIONS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRoleFilter(r)}
                    className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                      roleFilter === r
                        ? "bg-[#FAFAFA] text-[#08080A] font-semibold"
                        : "border border-white/[0.07] bg-[#17171A] text-[#8E8E93] hover:text-[#FAFAFA]"
                    }`}
                  >
                    {r === "all" ? t.allRoles : roleLabel(r, language)}
                  </button>
                ))}
              </div>

              <select
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as "all" | RegearStatus)
                }
                className="wl-input rounded-lg px-3 py-1.5 text-[13px]"
              >
                <option value="all">{t.allStatuses}</option>
                <option value="pending">{t.statusPending}</option>
                <option value="approved">{t.statusApproved}</option>
                <option value="rejected">{t.statusRejected}</option>
                <option value="paid">{t.statusPaid}</option>
              </select>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead>
                  <tr className="border-b border-white/[0.07] text-[11px] font-semibold uppercase tracking-wider text-[#8E8E93]">
                    <th className="py-2.5 pr-4">UTC</th>
                    <th className="py-2.5 pr-4">
                      {language === "es" ? "Víctima" : "Victim"}
                    </th>
                    <th className="py-2.5 pr-4">
                      {language === "es" ? "Ayudas / Tipo" : "Assists / Type"}
                    </th>
                    <th className="py-2.5 pr-4">
                      {language === "es" ? "Rol" : "Role"}
                    </th>
                    <th className="py-2.5 pr-4 text-right">IP</th>
                    <th className="py-2.5 pr-4 text-right">Regear</th>
                    <th className="py-2.5 pr-4">Estado</th>
                    <th className="py-2.5">
                      {language === "es" ? "Notas" : "Notes"}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {filtered.length === 0 ? (
                    <tr>
                      <td
                        colSpan={8}
                        className="py-6 text-center text-[13px] text-[#8E8E93]"
                      >
                        {language === "es"
                          ? "Sin muertes para los filtros seleccionados."
                          : "No deaths match the selected filters."}
                      </td>
                    </tr>
                  ) : (
                    filtered.map((rec) => (
                      <tr
                        key={rec.kill_event_id}
                        className="transition-colors hover:bg-[#17171A]"
                      >
                        <td className="tabular-nums py-2.5 pr-4 text-[12px] text-[#8E8E93]">
                          {rec.event_time_utc.replace("T", " ").slice(0, 16)}
                        </td>
                        <td className="py-2.5 pr-4">
                          <div className="font-semibold text-[#FAFAFA]">
                            {rec.victim_name}
                          </div>
                          <div className="tabular-nums text-[11.5px] text-[#8E8E93]">
                            #{rec.kill_event_id} · {rec.guild_name}
                          </div>
                        </td>
                        <td className="py-2.5 pr-4">
                          {rec.is_gank_alert ? (
                            <span className="tabular-nums inline-flex items-center gap-1 rounded-md border border-[#F87171]/30 bg-[#F87171]/10 px-2 py-0.5 text-[11.5px] font-medium text-[#F87171]">
                              <AlertTriangle className="h-3 w-3" />
                              {rec.assists_count} · {t.gankAlertTag}
                            </span>
                          ) : (
                            <span className="tabular-nums inline-flex items-center gap-1 rounded-md border border-[#34D399]/30 bg-[#34D399]/10 px-2 py-0.5 text-[11.5px] font-medium text-[#34D399]">
                              <Shield className="h-3 w-3" />
                              {rec.assists_count} · {t.ctaVerifiedTag}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 pr-4">
                          <span className="rounded-md border border-white/[0.07] bg-[#17171A] px-2 py-0.5 text-[12px] font-medium text-[#FAFAFA]">
                            {roleLabel(rec.detected_role, language)}
                          </span>
                        </td>
                        <td className="tabular-nums py-2.5 pr-4 text-right text-[#FAFAFA]">
                          {rec.item_power}
                        </td>
                        <td className="py-2.5 pr-4 text-right">
                          <input
                            type="number"
                            min={0}
                            step={50000}
                            value={rec.estimated_regear_silver}
                            onChange={(e) =>
                              void updateReview(rec, {
                                estimated_regear_silver: Math.max(
                                  0,
                                  Math.trunc(Number(e.target.value) || 0),
                                ),
                              })
                            }
                            className="wl-input tabular-nums w-28 rounded-lg px-2.5 py-1 text-right text-[13px] font-medium text-[#E2B866]"
                          />
                        </td>
                        <td className="py-2.5 pr-4">
                          <select
                            value={rec.status}
                            onChange={(e) =>
                              void updateReview(rec, {
                                status: e.target.value as RegearStatus,
                              })
                            }
                            className={`wl-input rounded-lg px-2.5 py-1 text-[13px] ${
                              rec.status === "approved" || rec.status === "paid"
                                ? "!text-[#34D399]"
                                : rec.status === "rejected"
                                  ? "!text-[#F87171]"
                                  : ""
                            }`}
                          >
                            <option value="pending">{t.statusPending}</option>
                            <option value="approved">{t.statusApproved}</option>
                            <option value="rejected">{t.statusRejected}</option>
                            <option value="paid">{t.statusPaid}</option>
                          </select>
                        </td>
                        <td className="py-2.5">
                          <div className="flex items-center gap-2">
                            <input
                              value={rec.reviewer_notes}
                              onChange={(e) =>
                                void updateReview(rec, {
                                  reviewer_notes: e.target.value,
                                })
                              }
                              placeholder="—"
                              className="wl-input w-36 rounded-lg px-2.5 py-1 text-[13px]"
                            />
                            {rec.status === "paid" && (
                              <CheckCircle2 className="h-4 w-4 shrink-0 text-[#34D399]" />
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Panel>
        </div>
      )}
    </div>
  );
}
