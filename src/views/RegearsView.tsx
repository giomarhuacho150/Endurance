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
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  CHART_COLORS,
  ChartCard,
  DarkChartTooltip,
  EmptyChartState,
  KpiCard,
  PageHeader,
  Panel,
} from "../components/ui";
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

  // Chart 1: Role breakdown (Tank / DPS / Healer / Support / Mount)
  const roleChartData = useMemo(() => {
    const buckets = [
      { key: "tank", label: language === "es" ? "Tanque" : "Tank", count: 0 },
      { key: "dps", label: "DPS", count: 0 },
      { key: "healer", label: "Healer", count: 0 },
      { key: "support", label: language === "es" ? "Soporte" : "Support", count: 0 },
      { key: "mount", label: language === "es" ? "Montura" : "Mount", count: 0 },
    ];
    for (const r of reviews) {
      if (r.detected_role === "tank") buckets[0].count += 1;
      else if (
        r.detected_role === "melee_dps" ||
        r.detected_role === "ranged_dps"
      )
        buckets[1].count += 1;
      else if (r.detected_role === "healer") buckets[2].count += 1;
      else if (r.detected_role === "support") buckets[3].count += 1;
      else if (r.detected_role === "battlemount") buckets[4].count += 1;
    }
    return buckets;
  }, [reviews, language]);

  // Chart 2: CTA-valid vs Possible-Gank donut
  const ctaDonutData = useMemo(() => {
    if (reviews.length === 0) return [];
    return [
      {
        key: "cta",
        name: t.ctaVerifiedTag,
        value: kpis.ctaValid,
        color: CHART_COLORS.emerald,
      },
      {
        key: "gank",
        name: t.gankAlertTag,
        value: kpis.gankAlerts,
        color: CHART_COLORS.rose,
      },
    ].filter((d) => d.value > 0);
  }, [reviews.length, kpis.ctaValid, kpis.gankAlerts, t]);

  // Chart 3: UTC death timeline grouped by hour
  const timelineChartData = useMemo(() => {
    const byHour = new Map<string, { hour: string; cta: number; gank: number }>();
    for (const r of reviews) {
      // event_time_utc is ISO string e.g. 2026-03-14T20:10:00Z
      const hourKey =
        r.event_time_utc.length >= 13
          ? `${r.event_time_utc.slice(11, 13)}:00`
          : "00:00";
      const cur = byHour.get(hourKey) ?? { hour: hourKey, cta: 0, gank: 0 };
      if (r.is_gank_alert) cur.gank += 1;
      else cur.cta += 1;
      byHour.set(hourKey, cur);
    }
    return Array.from(byHour.values()).sort((a, b) =>
      a.hour.localeCompare(b.hour),
    );
  }, [reviews]);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t.regearsTitle}
        subtitle={t.regearsSubtitle}
        actions={
          <button
            type="button"
            onClick={() => setShowOfflineImport((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#111318] px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-white/[0.2]"
          >
            <FileJson className="h-3.5 w-3.5 text-zinc-400" />
            {t.importKillboardJsonBtn}
          </button>
        }
      />

      {/* Inline Guild Search & Query Controls */}
      <Panel className="space-y-4 p-4">
        <div className="space-y-2.5 border-b border-white/[0.07] pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={server}
              onChange={(e) => {
                setServer(e.target.value as AlbionServer);
                setGuildSearchHits([]);
                setGuildSearchDone(false);
              }}
              className="wl-input rounded-md px-3 py-2 text-xs"
            >
              {(["americas", "europe", "asia"] as AlbionServer[]).map((srv) => (
                <option key={srv} value={srv}>
                  {serverLabel(srv, language)}
                </option>
              ))}
            </select>

            <div className="relative min-w-60 flex-1">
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
                className="wl-input w-full rounded-md py-2 pr-3 pl-9 text-xs placeholder:text-zinc-600"
              />
            </div>

            <button
              type="button"
              disabled={guildSearching || !guildSearchQuery.trim()}
              onClick={() => void handleSearchGuilds()}
              className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#090A0D] px-3.5 py-2 text-xs font-medium text-zinc-200 transition-colors hover:border-white/[0.2] disabled:opacity-50"
            >
              {guildSearching ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Search className="h-3.5 w-3.5 text-zinc-400" />
              )}
              {t.searchGuildBtn}
            </button>

            {hasValidGuildId && (
              <div className="inline-flex items-center gap-2 rounded-md border border-[#10B981]/30 bg-[#10B981]/10 px-3 py-1.5 text-xs text-[#10B981]">
                <Shield className="h-3.5 w-3.5" />
                <span className="font-medium">{guildName || guildId}</span>
                <span className="num-mono text-[10px] opacity-75">
                  {guildId}
                </span>
                <button
                  type="button"
                  onClick={clearSelectedGuild}
                  className="opacity-70 hover:opacity-100"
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
                  className="rounded-md border border-white/[0.1] bg-[#090A0D] px-3 py-1.5 text-left text-xs text-zinc-200 transition-colors hover:border-white/[0.22]"
                >
                  <div className="flex items-center gap-1.5 font-medium text-zinc-100">
                    <span>{hit.name}</span>
                    {hit.alliance_name && (
                      <span className="num-mono rounded border border-white/[0.08] bg-[#111318] px-1 py-0.5 text-[10px] text-zinc-400">
                        [{hit.alliance_name}]
                      </span>
                    )}
                  </div>
                  <div className="num-mono mt-0.5 text-[10px] text-zinc-500">
                    {hit.id}
                    {hit.kill_fame > 0 &&
                      ` · ${formatSilver(hit.kill_fame, language)} Fame`}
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
            <div className="flex items-start gap-2 rounded-md border border-[#F59E0B]/25 bg-[#F59E0B]/[0.06] px-3 py-2 text-xs text-[#F59E0B]">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{t.noGuildSelectedHelper}</span>
            </div>
          )}
        </div>

        {/* UTC Presets */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-[11px] text-zinc-400">
            <Clock className="h-3.5 w-3.5 text-zinc-500" />
            {t.utcPresetsLabel}:
          </span>
          {UTC_PRESETS.map((preset) => (
            <button
              key={preset.key}
              type="button"
              onClick={() => applyUtcPreset(preset)}
              className={`num-mono rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                activePreset === preset.key
                  ? "bg-zinc-100 text-[#090A0D]"
                  : "border border-white/[0.08] bg-[#090A0D] text-zinc-400 hover:border-white/[0.18] hover:text-zinc-200"
              }`}
            >
              {preset.key}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-5">
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">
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
              className="wl-input num-mono w-full rounded-md px-2.5 py-2 text-xs placeholder:text-zinc-600"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">
              {t.guildNameLabel}
            </label>
            <input
              value={guildName}
              onChange={(e) => setGuildName(e.target.value)}
              placeholder="MANDATORY!"
              className="wl-input w-full rounded-md px-2.5 py-2 text-xs placeholder:text-zinc-600"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">
              {t.utcStartLabel}
            </label>
            <input
              type="datetime-local"
              value={startUtc}
              onChange={(e) => {
                setStartUtc(e.target.value);
                setActivePreset(null);
              }}
              className="wl-input num-mono w-full rounded-md px-2.5 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">
              {t.utcEndLabel}
            </label>
            <input
              type="datetime-local"
              value={endUtc}
              onChange={(e) => {
                setEndUtc(e.target.value);
                setActivePreset(null);
              }}
              className="wl-input num-mono w-full rounded-md px-2.5 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">
              {t.assistThresholdLabel}
            </label>
            <input
              type="number"
              min={1}
              max={50}
              value={assistThreshold}
              onChange={(e) => setAssistThreshold(Number(e.target.value) || 1)}
              className="wl-input num-mono w-full rounded-md px-2.5 py-2 text-xs"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            disabled={loading || !hasValidGuildId}
            onClick={() => void handleFetchKillboard()}
            className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-[#090A0D] transition-colors hover:bg-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            {t.fetchKillboardBtn}
          </button>
          {warning && (
            <span className="rounded-md border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-3 py-1.5 text-xs text-[#F59E0B]">
              {warning}
            </span>
          )}
        </div>

        {showOfflineImport && (
          <div className="space-y-2 border-t border-white/[0.07] pt-3">
            <textarea
              value={offlineJson}
              onChange={(e) => setOfflineJson(e.target.value)}
              rows={4}
              placeholder='[{"EventId": 12345, "TimeStamp": "2026-03-14T20:10:00Z", "numberOfParticipants": 3, "Victim": {"Name": "Player", "GuildName": "MANDATORY!", "AverageItemPower": 1410, "Equipment": {"MainHand": {"Type": "T8_2H_MACE_MORGANA"}}}}]'
              className="wl-input num-mono w-full rounded-md p-2.5 text-[11px]"
            />
            <button
              type="button"
              onClick={() => void handleOfflineImport()}
              className="rounded-md bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-[#090A0D] hover:bg-white"
            >
              {language === "es" ? "Importar muertes" : "Import deaths"}
            </button>
          </div>
        )}
      </Panel>

      {/* KPI Strip (includes Total Estimated Regear Cost KPI) */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <KpiCard
          label={language === "es" ? "Muertes totales" : "Total deaths"}
          value={String(reviews.length)}
          sub={`${kpis.pending} ${t.statusPending.toLowerCase()}`}
        />
        <KpiCard
          label={t.ctaVerifiedTag}
          value={String(kpis.ctaValid)}
          sub={
            reviews.length > 0
              ? `${Math.round((kpis.ctaValid / reviews.length) * 100)}%`
              : "0%"
          }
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
          tone="amber"
        />
      </div>

      {/* 3 Data Visualizations: Role Breakdown, CTA vs Gank Donut, UTC Death Timeline */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <ChartCard title={t.chartRoleBreakdown} className="xl:col-span-4">
          {reviews.length === 0 ? (
            <EmptyChartState
              message={
                language === "es"
                  ? "Sin muertes registradas para desglosar por rol."
                  : "No deaths recorded to break down by role."
              }
            />
          ) : (
            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={roleChartData}
                  margin={{ top: 8, right: 8, left: 0, bottom: 4 }}
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    vertical={false}
                    stroke={CHART_COLORS.grid}
                  />
                  <XAxis dataKey="label" axisLine={false} tickLine={false} />
                  <YAxis
                    allowDecimals={false}
                    axisLine={false}
                    tickLine={false}
                    width={28}
                  />
                  <Tooltip
                    cursor={{ fill: "rgba(255,255,255,0.03)" }}
                    content={
                      <DarkChartTooltip
                        valueFormatter={(v) =>
                          `${v} ${language === "es" ? "muertes" : "deaths"}`
                        }
                      />
                    }
                  />
                  <Bar
                    dataKey="count"
                    name={language === "es" ? "Muertes" : "Deaths"}
                    fill={CHART_COLORS.white}
                    radius={[3, 3, 0, 0]}
                    maxBarSize={24}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </ChartCard>

        <ChartCard title={t.chartCtaVsGank} className="xl:col-span-4">
          {ctaDonutData.length === 0 ? (
            <EmptyChartState
              message={
                language === "es"
                  ? "Consulta la Killboard para separar CTA de posibles gankeos."
                  : "Query the Killboard to separate CTA deaths from possible ganks."
              }
            />
          ) : (
            <div className="flex items-center gap-4">
              <div className="h-44 w-40 shrink-0">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={ctaDonutData}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={40}
                      outerRadius={62}
                      paddingAngle={2}
                      stroke="none"
                    >
                      {ctaDonutData.map((entry) => (
                        <Cell key={entry.key} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip
                      content={
                        <DarkChartTooltip
                          valueFormatter={(v) =>
                            `${v} ${language === "es" ? "muertes" : "deaths"}`
                          }
                        />
                      }
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="flex-1 space-y-2.5">
                {ctaDonutData.map((entry) => {
                  const pct = Math.round(
                    (entry.value / Math.max(1, reviews.length)) * 100,
                  );
                  return (
                    <div key={entry.key} className="space-y-0.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="flex items-center gap-1.5 text-zinc-300">
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: entry.color }}
                          />
                          {entry.name}
                        </span>
                        <span className="num-mono font-medium text-zinc-100">
                          {entry.value}
                        </span>
                      </div>
                      <div className="num-mono text-right text-[10px] text-zinc-500">
                        {pct}%
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </ChartCard>

        <ChartCard title={t.chartUtcTimeline} className="xl:col-span-4">
          {timelineChartData.length === 0 ? (
            <EmptyChartState
              message={
                language === "es"
                  ? "Sin datos de muertes en la ventana UTC actual."
                  : "No death timestamps in the current UTC window."
              }
            />
          ) : (
            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={timelineChartData}
                  margin={{ top: 8, right: 8, left: 0, bottom: 4 }}
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    vertical={false}
                    stroke={CHART_COLORS.grid}
                  />
                  <XAxis dataKey="hour" axisLine={false} tickLine={false} />
                  <YAxis
                    allowDecimals={false}
                    axisLine={false}
                    tickLine={false}
                    width={28}
                  />
                  <Tooltip
                    cursor={{ fill: "rgba(255,255,255,0.03)" }}
                    content={
                      <DarkChartTooltip
                        valueFormatter={(v) =>
                          `${v} ${language === "es" ? "muertes" : "deaths"}`
                        }
                      />
                    }
                  />
                  <Bar
                    dataKey="cta"
                    name={t.ctaVerifiedTag}
                    stackId="utc"
                    fill={CHART_COLORS.emerald}
                    maxBarSize={20}
                  />
                  <Bar
                    dataKey="gank"
                    name={t.gankAlertTag}
                    stackId="utc"
                    fill={CHART_COLORS.rose}
                    radius={[3, 3, 0, 0]}
                    maxBarSize={20}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </ChartCard>
      </div>

      {/* Checklist Table */}
      <Panel className="p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-3">
          <div className="flex flex-wrap gap-1.5">
            {ROLE_OPTIONS.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRoleFilter(r)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  roleFilter === r
                    ? "bg-zinc-100 text-[#090A0D]"
                    : "border border-white/[0.07] bg-[#090A0D] text-zinc-400 hover:border-white/[0.15] hover:text-zinc-200"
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
            className="wl-input rounded-md px-2.5 py-1 text-xs"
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
              <tr className="border-b border-white/[0.07] text-[10px] font-medium uppercase tracking-wider text-zinc-500">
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
                <th className="py-2 pr-3 text-right">Regear</th>
                <th className="py-2 pr-3">Checklist</th>
                <th className="py-2">
                  {language === "es" ? "Notas" : "Notes"}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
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
                  <tr
                    key={rec.kill_event_id}
                    className="transition-colors hover:bg-white/[0.02]"
                  >
                    <td className="num-mono py-2.5 pr-3 text-[11px] text-zinc-400">
                      {rec.event_time_utc.replace("T", " ").slice(0, 16)}
                    </td>
                    <td className="py-2.5 pr-3">
                      <div className="font-medium text-zinc-100">
                        {rec.victim_name}
                      </div>
                      <div className="num-mono text-[10px] text-zinc-500">
                        #{rec.kill_event_id} · {rec.guild_name}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3">
                      {rec.is_gank_alert ? (
                        <span className="num-mono inline-flex items-center gap-1 rounded border border-[#EF4444]/30 bg-[#EF4444]/10 px-2 py-0.5 text-[11px] font-medium text-[#EF4444]">
                          <AlertTriangle className="h-3 w-3" />
                          {rec.assists_count} · {t.gankAlertTag}
                        </span>
                      ) : (
                        <span className="num-mono inline-flex items-center gap-1 rounded border border-[#10B981]/30 bg-[#10B981]/10 px-2 py-0.5 text-[11px] font-medium text-[#10B981]">
                          <Shield className="h-3 w-3" />
                          {rec.assists_count} · {t.ctaVerifiedTag}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 pr-3">
                      <span className="rounded border border-white/[0.08] bg-[#090A0D] px-2 py-0.5 text-[11px] text-zinc-200">
                        {roleLabel(rec.detected_role, language)}
                      </span>
                    </td>
                    <td className="num-mono py-2.5 pr-3 text-right text-zinc-300">
                      {rec.item_power}
                    </td>
                    <td className="py-2.5 pr-3 text-right">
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
                        className="wl-input num-mono w-28 rounded px-2 py-1 text-right text-xs text-zinc-100"
                      />
                    </td>
                    <td className="py-2.5 pr-3">
                      <select
                        value={rec.status}
                        onChange={(e) =>
                          void updateReview(rec, {
                            status: e.target.value as RegearStatus,
                          })
                        }
                        className="wl-input rounded px-2 py-1 text-xs"
                      >
                        <option value="pending">{t.statusPending}</option>
                        <option value="approved">{t.statusApproved}</option>
                        <option value="rejected">{t.statusRejected}</option>
                        <option value="paid">{t.statusPaid}</option>
                      </select>
                    </td>
                    <td className="py-2.5">
                      <div className="flex items-center gap-1.5">
                        <input
                          value={rec.reviewer_notes}
                          onChange={(e) =>
                            void updateReview(rec, {
                              reviewer_notes: e.target.value,
                            })
                          }
                          placeholder="—"
                          className="wl-input w-36 rounded px-2 py-1 text-xs"
                        />
                        {rec.status === "paid" && (
                          <CheckCircle2 className="h-3.5 w-3.5 text-[#10B981]" />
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
  );
}
