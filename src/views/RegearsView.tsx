import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileJson,
  Info,
  RefreshCw,
  Search,
  Shield,
  X,
} from "lucide-react";
import { formatSilver, roleLabel, serverLabel, TEXT } from "../lib/i18n";
import { api } from "../lib/tauri";
import type {
  AlbionServer,
  GuildProfile,
  GuildSearchHit,
  Language,
  RegearReviewRecord,
  RegearStatus,
} from "../types/whiteledger";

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
          ? `Killboard procesada: ${resp.matched_deaths} muertes coincidentes.`
          : `Killboard processed: ${resp.matched_deaths} matching deaths.`,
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
          ? `Importadas ${resp.matched_deaths} muertes al checklist local.`
          : `Imported ${resp.matched_deaths} deaths to local checklist.`,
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
    let pending = 0;
    let approved = 0;
    let paid = 0;
    let approvedSilver = 0;
    for (const r of reviews) {
      if (r.is_gank_alert) gankAlerts += 1;
      if (r.status === "pending") pending += 1;
      if (r.status === "approved") {
        approved += 1;
        approvedSilver += r.estimated_regear_silver;
      }
      if (r.status === "paid") {
        paid += 1;
        approvedSilver += r.estimated_regear_silver;
      }
    }
    return { gankAlerts, pending, approved, paid, approvedSilver };
  }, [reviews]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-zinc-100">
            {t.regearsTitle}
          </h2>
          <p className="mt-1 text-sm text-zinc-400">{t.regearsSubtitle}</p>
        </div>
        <button
          type="button"
          onClick={() => setShowOfflineImport((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:border-amber-500/50"
        >
          <FileJson className="h-3.5 w-3.5 text-amber-400" />
          {t.importKillboardJsonBtn}
        </button>
      </div>

      {/* Inline Guild Search + Query Filters */}
      <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
        {/* Inline Killboard Guild Search Row */}
        <div className="space-y-2.5 border-b border-zinc-800 pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={server}
              onChange={(e) => {
                setServer(e.target.value as AlbionServer);
                setGuildSearchHits([]);
                setGuildSearchDone(false);
              }}
              className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
            >
              {(["americas", "europe", "asia"] as AlbionServer[]).map((srv) => (
                <option key={srv} value={srv}>
                  {serverLabel(srv, language)}
                </option>
              ))}
            </select>

            <div className="relative min-w-64 flex-1">
              <Search className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-zinc-500" />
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
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 py-2 pr-3 pl-9 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500/60 focus:outline-none"
              />
            </div>

            <button
              type="button"
              disabled={guildSearching || !guildSearchQuery.trim()}
              onClick={() => void handleSearchGuilds()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3.5 py-2 text-xs font-medium text-zinc-100 transition hover:border-amber-500/50 hover:bg-zinc-700 disabled:opacity-50"
            >
              {guildSearching ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Search className="h-3.5 w-3.5 text-amber-400" />
              )}
              {t.searchGuildBtn}
            </button>

            {hasValidGuildId && (
              <div className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-200">
                <Shield className="h-3.5 w-3.5 text-emerald-400" />
                <span className="font-medium">
                  {guildName || guildId}
                </span>
                <span className="font-mono text-[10px] text-emerald-300/70">
                  {guildId}
                </span>
                <button
                  type="button"
                  onClick={clearSelectedGuild}
                  title={language === "es" ? "Limpiar gremio" : "Clear guild"}
                  className="text-emerald-300/70 hover:text-emerald-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          {/* Guild Search Results */}
          {guildSearchHits.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-1">
              {guildSearchHits.slice(0, 8).map((hit) => (
                <button
                  key={hit.id}
                  type="button"
                  onClick={() => selectGuildHit(hit)}
                  className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-left text-xs text-zinc-200 transition hover:border-amber-500/60 hover:bg-zinc-900"
                >
                  <div className="flex items-center gap-1.5 font-medium text-zinc-100">
                    <span>{hit.name}</span>
                    {hit.alliance_name && (
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-amber-300">
                        [{hit.alliance_name}]
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 text-[10px] text-zinc-500">
                    <span className="font-mono">{hit.id}</span>
                    {hit.kill_fame > 0 && (
                      <span>
                        · {formatSilver(hit.kill_fame, language)} Kill Fame
                      </span>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}

          {guildSearchDone && guildSearchHits.length === 0 && (
            <div className="text-xs text-zinc-500">
              {language === "es"
                ? `No se encontraron gremios en ${serverLabel(server, language)} con ese nombre.`
                : `No guilds found on ${serverLabel(server, language)} with that name.`}
            </div>
          )}

          {!hasValidGuildId && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>{t.noGuildSelectedHelper}</span>
            </div>
          )}
        </div>

        {/* UTC Presets + Manual Filters */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-xs text-zinc-400">
              <Clock className="h-3.5 w-3.5 text-amber-400" />
              {t.utcPresetsLabel}:
            </span>
            {UTC_PRESETS.map((preset) => (
              <button
                key={preset.key}
                type="button"
                onClick={() => applyUtcPreset(preset)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  activePreset === preset.key
                    ? "bg-amber-500 text-zinc-950"
                    : "border border-zinc-700 bg-zinc-950 text-zinc-300 hover:border-amber-500/50 hover:text-amber-200"
                }`}
              >
                {preset.key}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-5">
          <div>
            <label className="mb-1 block text-xs text-zinc-400">
              {t.guildIdLabel}
            </label>
            <input
              value={guildId}
              onChange={(e) => setGuildId(e.target.value)}
              placeholder={
                language === "es"
                  ? "Usa el buscador arriba..."
                  : "Use search bar above..."
              }
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-600"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">
              {t.guildNameLabel}
            </label>
            <input
              value={guildName}
              onChange={(e) => setGuildName(e.target.value)}
              placeholder="MANDATORY!"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">
              {t.utcStartLabel}
            </label>
            <input
              type="datetime-local"
              value={startUtc}
              onChange={(e) => {
                setStartUtc(e.target.value);
                setActivePreset(null);
              }}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">
              {t.utcEndLabel}
            </label>
            <input
              type="datetime-local"
              value={endUtc}
              onChange={(e) => {
                setEndUtc(e.target.value);
                setActivePreset(null);
              }}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">
              {t.assistThresholdLabel}
            </label>
            <input
              type="number"
              min={1}
              max={50}
              value={assistThreshold}
              onChange={(e) => setAssistThreshold(Number(e.target.value) || 1)}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs tabular-nums text-amber-300"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            disabled={loading || !hasValidGuildId}
            onClick={() => void handleFetchKillboard()}
            className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            {t.fetchKillboardBtn}
          </button>
          {warning && (
            <span className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
              {warning}
            </span>
          )}
        </div>

        {showOfflineImport && (
          <div className="space-y-2 border-t border-zinc-800 pt-3">
            <textarea
              value={offlineJson}
              onChange={(e) => setOfflineJson(e.target.value)}
              rows={5}
              placeholder='[{"EventId": 12345, "TimeStamp": "2026-03-14T20:10:00Z", "numberOfParticipants": 3, "Victim": {"Name": "Player", "GuildName": "MANDATORY!", "AverageItemPower": 1410, "Equipment": {"MainHand": {"Type": "T8_2H_MACE_MORGANA"}}}}]'
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-[11px] text-zinc-200"
            />
            <button
              type="button"
              onClick={() => void handleOfflineImport()}
              className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25"
            >
              {language === "es" ? "Importar muertes" : "Import deaths"}
            </button>
          </div>
        )}
      </section>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Kpi label="Total" value={String(reviews.length)} />
        <Kpi
          label={t.gankAlertTag}
          value={String(kpis.gankAlerts)}
          tone="rose"
        />
        <Kpi label={t.statusPending} value={String(kpis.pending)} />
        <Kpi
          label={`${t.statusApproved} / ${t.statusPaid}`}
          value={`${kpis.approved} / ${kpis.paid}`}
          tone="emerald"
        />
        <Kpi
          label="Regear Silver"
          value={formatSilver(kpis.approvedSilver, language)}
          tone="amber"
        />
      </div>

      {/* Checklist Table */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {ROLE_OPTIONS.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRoleFilter(r)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                  roleFilter === r
                    ? "bg-zinc-100 text-zinc-950"
                    : "bg-zinc-800 text-zinc-400 hover:text-zinc-100"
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
            className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-200"
          >
            <option value="all">{t.allStatuses}</option>
            <option value="pending">{t.statusPending}</option>
            <option value="approved">{t.statusApproved}</option>
            <option value="rejected">{t.statusRejected}</option>
            <option value="paid">{t.statusPaid}</option>
          </select>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-zinc-800 text-[11px] uppercase tracking-wider text-zinc-500">
                <th className="py-2 pr-3">UTC</th>
                <th className="py-2 pr-3">
                  {language === "es" ? "Víctima" : "Victim"}
                </th>
                <th className="py-2 pr-3">
                  {language === "es" ? "Ayudas / Tipo" : "Assists / Type"}
                </th>
                <th className="py-2 pr-3">
                  {language === "es" ? "Rol" : "Role"}
                </th>
                <th className="py-2 pr-3 text-right">IP</th>
                <th className="py-2 pr-3 text-right">Regear (silver)</th>
                <th className="py-2 pr-3">Checklist</th>
                <th className="py-2">
                  {language === "es" ? "Notas" : "Notes"}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {filtered.length === 0 ? (
                <tr>
                  <td
                    colSpan={8}
                    className="py-8 text-center text-xs text-zinc-500"
                  >
                    {language === "es"
                      ? "No hay muertes registradas para estos filtros. Busca tu gremio arriba y consulta la Killboard."
                      : "No deaths recorded for these filters. Search your guild above and query the Killboard."}
                  </td>
                </tr>
              ) : (
                filtered.map((rec) => (
                  <tr key={rec.kill_event_id} className="hover:bg-zinc-800/30">
                    <td className="py-2 pr-3 font-mono text-[11px] text-zinc-400">
                      {rec.event_time_utc.replace("T", " ").slice(0, 16)}
                    </td>
                    <td className="py-2 pr-3">
                      <div className="font-medium text-zinc-100">
                        {rec.victim_name}
                      </div>
                      <div className="text-[10px] text-zinc-500">
                        #{rec.kill_event_id} · {rec.guild_name}
                      </div>
                    </td>
                    <td className="py-2 pr-3">
                      {rec.is_gank_alert ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-300">
                          <AlertTriangle className="h-3 w-3" />
                          {rec.assists_count} · {t.gankAlertTag}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                          <Shield className="h-3 w-3" />
                          {rec.assists_count} · {t.ctaVerifiedTag}
                        </span>
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      <span className="rounded bg-zinc-800 px-2 py-0.5 text-[11px] font-medium text-zinc-200">
                        {roleLabel(rec.detected_role, language)}
                      </span>
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums text-zinc-300">
                      {rec.item_power}
                    </td>
                    <td className="py-2 pr-3 text-right">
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
                        className="w-28 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-right text-xs tabular-nums text-amber-200"
                      />
                    </td>
                    <td className="py-2 pr-3">
                      <select
                        value={rec.status}
                        onChange={(e) =>
                          void updateReview(rec, {
                            status: e.target.value as RegearStatus,
                          })
                        }
                        className="rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-100"
                      >
                        <option value="pending">{t.statusPending}</option>
                        <option value="approved">{t.statusApproved}</option>
                        <option value="rejected">{t.statusRejected}</option>
                        <option value="paid">{t.statusPaid}</option>
                      </select>
                    </td>
                    <td className="py-2">
                      <div className="flex items-center gap-1.5">
                        <input
                          value={rec.reviewer_notes}
                          onChange={(e) =>
                            void updateReview(rec, {
                              reviewer_notes: e.target.value,
                            })
                          }
                          placeholder="—"
                          className="w-40 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-300"
                        />
                        {rec.status === "paid" && (
                          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function Kpi({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: string;
  tone?: "default" | "rose" | "emerald" | "amber";
}) {
  const color =
    tone === "rose"
      ? "text-rose-300"
      : tone === "emerald"
        ? "text-emerald-300"
        : tone === "amber"
          ? "text-amber-300"
          : "text-zinc-100";
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2.5">
      <div className="text-[11px] text-zinc-500">{label}</div>
      <div className={`mt-1 text-base font-semibold tabular-nums ${color}`}>
        {value}
      </div>
    </div>
  );
}
