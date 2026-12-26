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
import {
  activityShortLabel,
  formatSilver,
  roleLabel,
  serverLabel,
  TEXT,
} from "../lib/i18n";
import { api, copyToClipboard, downloadTextFile } from "../lib/tauri";
import type {
  AlbionServer,
  AuditSessionRecord,
  FineDestination,
  GuildProfile,
  GuildSearchHit,
  Language,
  SplitDbRecord,
} from "../types/whiteledger";

interface GuildHubViewProps {
  language: Language;
  profiles: GuildProfile[];
  activeProfile: GuildProfile | null;
  onProfileSaved: (profile: GuildProfile) => Promise<void>;
  onSelectProfile: (profileId: string) => Promise<void>;
  onNotify: (msg: string) => void;
}

const CONTENT_TYPES = [
  "world_boss",
  "avalonian",
  "ganking",
  "tracking",
  "static_dungeon",
  "zvz",
] as const;

const CONTENT_PALETTE: Record<string, string> = {
  world_boss: "#10B981",
  avalonian: "#E4E4E7",
  ganking: "#EF4444",
  tracking: "#F59E0B",
  static_dungeon: "#94A3B8",
  zvz: "#64748B",
};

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
  const [showImportBox, setShowImportBox] = useState(false);

  const [splits, setSplits] = useState<SplitDbRecord[]>([]);
  const [audits, setAudits] = useState<AuditSessionRecord[]>([]);
  const [chartMode, setChartMode] = useState<"bar" | "donut">("bar");

  useEffect(() => {
    if (activeProfile) {
      setDraft(activeProfile);
      setRosterText(activeProfile.members.join("\n"));
    }
  }, [activeProfile]);

  useEffect(() => {
    api
      .listSplitRecords(100)
      .then(setSplits)
      .catch(() => setSplits([]));
    api
      .listAuditSessions(100)
      .then(setAudits)
      .catch(() => setAudits([]));
  }, [activeProfile?.id]);

  const totalTrackedSilver = useMemo(
    () => splits.reduce((sum, s) => sum + s.gross_silver, 0),
    [splits],
  );

  const totalDistributedSilver = useMemo(
    () => splits.reduce((sum, s) => sum + s.net_distributable_silver, 0),
    [splits],
  );

  const activityBreakdown = useMemo(() => {
    const counts = new Map<string, { sessions: number; silver: number }>();
    for (const key of CONTENT_TYPES) {
      counts.set(key, { sessions: 0, silver: 0 });
    }
    for (const s of splits) {
      const cur = counts.get(s.activity_type) ?? { sessions: 0, silver: 0 };
      cur.sessions += 1;
      cur.silver += s.gross_silver;
      counts.set(s.activity_type, cur);
    }
    for (const a of audits) {
      const cur = counts.get(a.activity_type) ?? { sessions: 0, silver: 0 };
      cur.sessions += 1;
      counts.set(a.activity_type, cur);
    }
    return CONTENT_TYPES.map((key) => {
      const item = counts.get(key) ?? { sessions: 0, silver: 0 };
      return {
        key,
        name: activityShortLabel(key),
        sessions: item.sessions,
        silver: item.silver,
        color: CONTENT_PALETTE[key] ?? CHART_COLORS.slate,
      };
    });
  }, [splits, audits]);

  const nonZeroActivity = useMemo(
    () => activityBreakdown.filter((item) => item.sessions > 0),
    [activityBreakdown],
  );

  const discordTemplates = useMemo(() => {
    const guildTitle = draft?.name || "WhiteLedger Guild";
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
          body: `## ${guildTitle} — Reglas de Loot Split\n- Impuesto del gremio: **${taxPct}%**\n- Descuento estándar de tab: **-${tabPct}%**\n- Pago fijo de Scout: **${scoutPay} silver**\n- Todo botín se deposita en el cofre asignado al finalizar la sesión.`,
        },
        {
          id: "cta_regear",
          label: "Aviso de Regear CTA",
          body: `## ${guildTitle} — Requisito de Regears CTA\n- IP mínimo requerido: **${minIp} IP**\n- Umbral de combate CTA: **${minAssists}+ ayudas**\n- Sube tu muerte con build oficial antes del cierre de ventana UTC.`,
        },
        {
          id: "chest_audit",
          label: "Recordatorio de Auditoría",
          body: `## ${guildTitle} — Cierre de Cofre\n- El cofre ha sido auditado con WhiteLedger.\n- Los jugadores con ítems faltantes tienen 24h para regularizar o indicar muerte en combate.`,
        },
      ];
    }

    return [
      {
        id: "split_rules",
        label: "Split Rules",
        body: `## ${guildTitle} — Loot Split Policy\n- Guild tax: **${taxPct}%**\n- Standard tab discount: **-${tabPct}%**\n- Fixed Scout pay: **${scoutPay} silver**\n- Deposit all loot into the assigned guild tab immediately after content.`,
      },
      {
        id: "cta_regear",
        label: "CTA Regear Notice",
        body: `## ${guildTitle} — CTA Regear Requirements\n- Minimum IP: **${minIp} IP**\n- CTA assist threshold: **${minAssists}+ assists**\n- Submit official CTA deaths within the active UTC window.`,
      },
      {
        id: "chest_audit",
        label: "Audit Reminder",
        body: `## ${guildTitle} — Chest Audit Complete\n- The guild tab has been audited in WhiteLedger.\n- Players with missing items have 24h to deposit or confirm combat loss.`,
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
        `whiteledger-profile-${draft.name.toLowerCase().replace(/\s+/g, "-")}.json`,
        "application/json",
      );
      onNotify(
        language === "es"
          ? "Perfil exportado y copiado al portapapeles."
          : "Profile exported and copied to clipboard.",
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
      <PageHeader
        title={t.guildTitle}
        subtitle={t.guildSubtitle}
        actions={
          <>
            <select
              value={activeProfile?.id ?? ""}
              onChange={(e) => void onSelectProfile(e.target.value)}
              className="wl-input rounded-md px-2.5 py-1.5 text-xs"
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
              className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#111318] px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-white/[0.2]"
            >
              <Plus className="h-3.5 w-3.5" />
              {t.newProfileBtn}
            </button>
            <button
              type="button"
              onClick={() => void handleExportJson()}
              className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#111318] px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-white/[0.2]"
            >
              <Download className="h-3.5 w-3.5" />
              {t.exportProfileBtn}
            </button>
            <button
              type="button"
              onClick={() => setShowImportBox((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#111318] px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-white/[0.2]"
            >
              <Upload className="h-3.5 w-3.5" />
              {t.importProfileBtn}
            </button>
          </>
        }
      />

      {showImportBox && (
        <Panel className="space-y-3 p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-200">
              {t.importProfileBtn}
            </span>
            <label className="cursor-pointer rounded-md border border-white/[0.1] bg-[#090A0D] px-2.5 py-1 text-xs text-zinc-300 hover:border-white/[0.2]">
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
            rows={4}
            placeholder='{"name": "My Guild", ...}'
            className="wl-input num-mono w-full rounded-md p-2.5 text-xs"
          />
          <button
            type="button"
            onClick={() => void handleImportJson()}
            className="rounded-md bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-[#090A0D] hover:bg-white"
          >
            {language === "es" ? "Importar perfil" : "Import profile"}
          </button>
        </Panel>
      )}

      {/* Officer KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard
          label={t.kpiTrackedSilver}
          value={formatSilver(totalTrackedSilver, language)}
          sub={
            totalDistributedSilver > 0
              ? `${formatSilver(totalDistributedSilver, language)} ${language === "es" ? "repartido" : "paid out"}`
              : "silver"
          }
          tone="emerald"
        />
        <KpiCard
          label={t.kpiSavedSplits}
          value={String(splits.length)}
          sub={language === "es" ? "Sesiones calculadas" : "Calculated runs"}
        />
        <KpiCard
          label={t.kpiSavedAudits}
          value={String(audits.length)}
          sub={language === "es" ? "Cofres revisados" : "Reviewed chests"}
        />
        <KpiCard
          label={t.kpiRosterCount}
          value={String(draft.members.length)}
          sub={serverLabel(draft.server, language)}
        />
      </div>

      {/* Activity Visualization + History & Discord Templates */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <ChartCard
          title={t.chartActivityBreakdown}
          subtitle={
            language === "es"
              ? "Splits y auditorías guardadas por tipo de contenido"
              : "Saved splits & audits grouped by content type"
          }
          right={
            <div className="flex rounded-md border border-white/[0.08] bg-[#090A0D] p-0.5">
              <button
                type="button"
                onClick={() => setChartMode("bar")}
                className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  chartMode === "bar"
                    ? "bg-zinc-100 text-[#090A0D]"
                    : "text-zinc-500 hover:text-zinc-200"
                }`}
              >
                {language === "es" ? "Barras" : "Bar"}
              </button>
              <button
                type="button"
                onClick={() => setChartMode("donut")}
                className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  chartMode === "donut"
                    ? "bg-zinc-100 text-[#090A0D]"
                    : "text-zinc-500 hover:text-zinc-200"
                }`}
              >
                Donut
              </button>
            </div>
          }
          className="lg:col-span-7"
        >
          {nonZeroActivity.length === 0 ? (
            <EmptyChartState
              message={
                language === "es"
                  ? "Guarda un Split o una Auditoría para ver la distribución por contenido (WB, Ava, Gank, Tracking, ZvZ)."
                  : "Save a Split or Audit session to chart guild activity across WB, Ava, Gank, Tracking, and ZvZ."
              }
            />
          ) : chartMode === "bar" ? (
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={activityBreakdown}
                  margin={{ top: 8, right: 12, left: 0, bottom: 4 }}
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    vertical={false}
                    stroke={CHART_COLORS.grid}
                  />
                  <XAxis dataKey="name" axisLine={false} tickLine={false} />
                  <YAxis
                    allowDecimals={false}
                    axisLine={false}
                    tickLine={false}
                    width={32}
                  />
                  <Tooltip
                    cursor={{ fill: "rgba(255,255,255,0.03)" }}
                    content={
                      <DarkChartTooltip
                        valueFormatter={(v) =>
                          `${v} ${language === "es" ? "sesiones" : "sessions"}`
                        }
                      />
                    }
                  />
                  <Bar
                    dataKey="sessions"
                    name={language === "es" ? "Sesiones" : "Sessions"}
                    radius={[3, 3, 0, 0]}
                    maxBarSize={28}
                  >
                    {activityBreakdown.map((entry) => (
                      <Cell key={entry.key} fill={entry.color} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-4 sm:flex-row">
              <div className="h-48 w-48 shrink-0">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={nonZeroActivity}
                      dataKey="sessions"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={44}
                      outerRadius={70}
                      paddingAngle={2}
                      stroke="none"
                    >
                      {nonZeroActivity.map((entry) => (
                        <Cell key={entry.key} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip
                      content={
                        <DarkChartTooltip
                          valueFormatter={(v) =>
                            `${v} ${language === "es" ? "sesiones" : "sessions"}`
                          }
                        />
                      }
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="w-full flex-1 space-y-2">
                {nonZeroActivity.map((entry) => (
                  <div
                    key={entry.key}
                    className="flex items-center justify-between text-xs"
                  >
                    <span className="flex items-center gap-2 text-zinc-300">
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: entry.color }}
                      />
                      {entry.name}
                    </span>
                    <span className="num-mono text-zinc-400">
                      <strong className="text-zinc-100">{entry.sessions}</strong>
                      {entry.silver > 0 &&
                        ` · ${formatSilver(entry.silver, language)}`}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </ChartCard>

        {/* Discord Templates & Recent History */}
        <div className="flex flex-col gap-4 lg:col-span-5">
          <Panel className="p-4">
            <h3 className="mb-2.5 text-xs font-medium tracking-wide text-zinc-200">
              {t.discordTemplatesTitle}
            </h3>
            <div className="space-y-1.5">
              {discordTemplates.map((tpl) => (
                <div
                  key={tpl.id}
                  className="flex items-center justify-between gap-2 rounded-md border border-white/[0.07] bg-[#090A0D] px-3 py-2"
                >
                  <span className="truncate text-xs text-zinc-300">
                    {tpl.label}
                  </span>
                  <button
                    type="button"
                    onClick={async () => {
                      await copyToClipboard(tpl.body);
                      onNotify(t.copied);
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-white/[0.1] bg-[#111318] px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:border-white/[0.2] hover:text-zinc-100"
                  >
                    <ClipboardCopy className="h-3 w-3" />
                    {language === "es" ? "Copiar" : "Copy"}
                  </button>
                </div>
              ))}
            </div>
          </Panel>

          <Panel className="flex-1 p-4">
            <h3 className="mb-2.5 text-xs font-medium tracking-wide text-zinc-200">
              {t.historySummaryTitle}
            </h3>
            {splits.length === 0 && audits.length === 0 ? (
              <p className="text-xs text-zinc-500">
                {language === "es"
                  ? "Aún no hay splits ni auditorías guardadas."
                  : "No saved splits or audits yet."}
              </p>
            ) : (
              <div className="space-y-1.5">
                {splits.slice(0, 3).map((rec) => (
                  <div
                    key={rec.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-white/[0.06] bg-[#090A0D] px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-zinc-200">
                        {rec.title}
                      </div>
                      <div className="num-mono text-[10px] text-zinc-500">
                        {activityShortLabel(rec.activity_type)} ·{" "}
                        {rec.created_at.slice(0, 10)}
                      </div>
                    </div>
                    <span className="num-mono shrink-0 text-[11px] font-medium text-[#10B981]">
                      {formatSilver(rec.net_distributable_silver, language)}
                    </span>
                  </div>
                ))}
                {audits.slice(0, 2).map((a) => (
                  <div
                    key={a.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-white/[0.06] bg-[#090A0D] px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-zinc-200">
                        {a.title}
                      </div>
                      <div className="num-mono text-[10px] text-zinc-500">
                        {language === "es" ? "Auditoría" : "Audit"} ·{" "}
                        {a.created_at.slice(0, 10)}
                      </div>
                    </div>
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                        a.status === "has_missing"
                          ? "border-[#EF4444]/30 bg-[#EF4444]/10 text-[#EF4444]"
                          : "border-[#10B981]/30 bg-[#10B981]/10 text-[#10B981]"
                      }`}
                    >
                      {a.status === "has_missing"
                        ? t.statusMissing
                        : "OK"}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </div>
      </div>

      {/* Guild Identity & Server */}
      <Panel className="space-y-4 p-5">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
          {t.guildIdentity}
        </h3>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          <div>
            <label className="mb-1.5 block text-[11px] text-zinc-400">
              {t.guildNameLabel}
            </label>
            <input
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              className="wl-input w-full rounded-md px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[11px] text-zinc-400">
              {t.guildIdLabel}
            </label>
            <input
              value={draft.guild_id ?? ""}
              onChange={(e) =>
                setDraft({ ...draft, guild_id: e.target.value || null })
              }
              className="wl-input num-mono w-full rounded-md px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[11px] text-zinc-400">
              {language === "es" ? "Servidor" : "Server"}
            </label>
            <select
              value={draft.server}
              onChange={(e) =>
                setDraft({ ...draft, server: e.target.value as AlbionServer })
              }
              className="wl-input w-full rounded-md px-3 py-2 text-xs"
            >
              {(["americas", "europe", "asia"] as AlbionServer[]).map((srv) => (
                <option key={srv} value={srv}>
                  {serverLabel(srv, language)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1.5 block text-[11px] text-zinc-400">
              {language === "es" ? "Alianza" : "Alliance Tag"}
            </label>
            <input
              value={draft.alliance_tag ?? ""}
              onChange={(e) =>
                setDraft({ ...draft, alliance_tag: e.target.value || null })
              }
              placeholder="[ALLY]"
              className="wl-input w-full rounded-md px-3 py-2 text-xs"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.07] pt-3">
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
                ? "Buscar gremio en Killboard pública..."
                : "Search guild on public Killboard..."
            }
            className="wl-input w-64 rounded-md px-3 py-1.5 text-xs"
          />
          <button
            type="button"
            disabled={searching}
            onClick={() => void handleSearchGuild()}
            className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#090A0D] px-3 py-1.5 text-xs text-zinc-200 transition-colors hover:border-white/[0.2]"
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
              className="inline-flex items-center gap-1.5 rounded-md border border-[#10B981]/30 bg-[#10B981]/10 px-3 py-1.5 text-xs text-[#10B981] transition-colors hover:bg-[#10B981]/20"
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
                className="rounded-md border border-white/[0.1] bg-[#090A0D] px-3 py-1.5 text-left text-xs text-zinc-200 transition-colors hover:border-white/[0.22]"
              >
                <div className="font-medium">{hit.name}</div>
                <div className="num-mono text-[10px] text-zinc-500">
                  {hit.id}
                </div>
              </button>
            ))}
          </div>
        )}
      </Panel>

      {/* Default Economy & Regear Rules */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Panel className="space-y-4 p-5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
            {t.economyRulesTitle}
          </h3>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1.5 block text-[11px] text-zinc-400">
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
                className="wl-input num-mono w-full rounded-md px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[11px] text-zinc-400">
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
                className="wl-input num-mono w-full rounded-md px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[11px] text-zinc-400">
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
                className="wl-input num-mono w-full rounded-md px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[11px] text-zinc-400">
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
                className="wl-input w-full rounded-md px-3 py-2 text-xs"
              >
                <option value="guild_fund">{t.fineDestGuild}</option>
                <option value="redistribute_to_party">{t.fineDestParty}</option>
              </select>
            </div>
          </div>
        </Panel>

        <Panel className="space-y-4 p-5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
            {t.regearRulesTitle}
          </h3>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1.5 block text-[11px] text-zinc-400">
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
                className="wl-input num-mono w-full rounded-md px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[11px] text-zinc-400">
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
                className="wl-input num-mono w-full rounded-md px-3 py-2 text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {[
              "tank",
              "healer",
              "support",
              "melee_dps",
              "ranged_dps",
              "battlemount",
            ].map((roleKey) => (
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
                  className="wl-input num-mono w-full rounded-md px-2.5 py-1.5 text-xs"
                />
              </div>
            ))}
          </div>
        </Panel>
      </div>

      {/* Member Roster */}
      <Panel className="p-5">
        <div className="mb-2.5 flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
            {t.rosterTitle}
          </h3>
          <span className="num-mono text-[11px] text-zinc-500">
            {rosterText
              .split("\n")
              .map((l) => l.trim())
              .filter(Boolean).length}{" "}
            {language === "es" ? "miembros" : "members"}
          </span>
        </div>
        <textarea
          value={rosterText}
          onChange={(e) => setRosterText(e.target.value)}
          rows={5}
          placeholder="CallerRex&#10;TankIron&#10;HealLuna&#10;ScoutEye"
          className="wl-input num-mono w-full rounded-md p-3 text-xs"
        />

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-4 py-2 text-xs font-semibold text-[#090A0D] transition-colors hover:bg-white"
          >
            <Save className="h-3.5 w-3.5" />
            {t.saveProfileBtn}
          </button>
        </div>
      </Panel>
    </div>
  );
}
