import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileJson,
  RefreshCw,
  Shield,
} from "lucide-react";
import { formatSilver, roleLabel, serverLabel, TEXT } from "../lib/i18n";
import { api } from "../lib/tauri";
import type {
  AlbionServer,
  GuildProfile,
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

export function RegearsView({
  language,
  activeProfile,
  defaultServer,
  onNotify,
}: RegearsViewProps) {
  const t = TEXT[language];
  const [server, setServer] = useState<AlbionServer>(defaultServer);
  const [guildId, setGuildId] = useState(activeProfile?.guild_id ?? "");
  const [guildName, setGuildName] = useState(activeProfile?.name ?? "");
  const [startUtc, setStartUtc] = useState(() => {
    const d = new Date(Date.now() - 4 * 60 * 60 * 1000);
    return d.toISOString().slice(0, 16);
  });
  const [endUtc, setEndUtc] = useState(() =>
    new Date().toISOString().slice(0, 16),
  );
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
      setGuildId(activeProfile.guild_id ?? "");
      setGuildName(activeProfile.name);
      setAssistThreshold(activeProfile.regear.cta_min_assists);
    }
  }, [defaultServer, activeProfile]);

  useEffect(() => {
    api
      .listRegearReviews(server, 200)
      .then(setReviews)
      .catch(() => setReviews([]));
  }, [server]);

  async function handleFetchKillboard() {
    setLoading(true);
    setWarning(null);
    try {
      const resp = await api.fetchCtaRegears({
        server,
        guild_id: guildId.trim() || null,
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
          ? `Importadas ${resp.matched_deaths} muertes offline a SQLite.`
          : `Imported ${resp.matched_deaths} offline deaths to SQLite.`,
      );
    } catch (err) {
      onNotify(String(err));
    }
  }

  async function updateReview(
    rec: RegearReviewRecord,
    patch: Partial<Pick<RegearReviewRecord, "status" | "reviewer_notes" | "estimated_regear_silver">>,
  ) {
    const updated = { ...rec, ...patch };
    setReviews((prev) =>
      prev.map((r) =>
        r.kill_event_id === rec.kill_event_id ? updated : r,
      ),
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

      {/* Filters */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-6">
          <div>
            <label className="mb-1 block text-xs text-zinc-400">Server</label>
            <select
              value={server}
              onChange={(e) => setServer(e.target.value as AlbionServer)}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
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
              {t.guildIdLabel}
            </label>
            <input
              value={guildId}
              onChange={(e) => setGuildId(e.target.value)}
              placeholder="e.g. aBcDeF..."
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">
              {t.guildNameLabel}
            </label>
            <input
              value={guildName}
              onChange={(e) => setGuildName(e.target.value)}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">
              {t.utcStartLabel}
            </label>
            <input
              type="datetime-local"
              value={startUtc}
              onChange={(e) => setStartUtc(e.target.value)}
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
              onChange={(e) => setEndUtc(e.target.value)}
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

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={handleFetchKillboard}
            className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400 disabled:opacity-50"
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
          <div className="mt-4 space-y-2 border-t border-zinc-800 pt-3">
            <textarea
              value={offlineJson}
              onChange={(e) => setOfflineJson(e.target.value)}
              rows={5}
              placeholder='[{"EventId": 12345, "TimeStamp": "2026-03-14T20:10:00Z", "numberOfParticipants": 3, "Victim": {"Name": "Player", "GuildName": "WhiteLedger", "AverageItemPower": 1410, "Equipment": {"MainHand": {"Type": "T8_2H_MACE_MORGANA"}}}}]'
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-[11px] text-zinc-200"
            />
            <button
              type="button"
              onClick={handleOfflineImport}
              className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25"
            >
              {language === "es" ? "Importar a SQLite" : "Import to SQLite"}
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
                      ? "No hay muertes registradas para estos filtros. Consulta la Killboard o importa JSON."
                      : "No deaths recorded for these filters. Fetch Killboard or import offline JSON."}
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
                          updateReview(rec, {
                            estimated_regear_silver:
                              Math.max(0, Math.trunc(Number(e.target.value) || 0)),
                          })
                        }
                        className="w-28 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-right text-xs tabular-nums text-amber-200"
                      />
                    </td>
                    <td className="py-2 pr-3">
                      <select
                        value={rec.status}
                        onChange={(e) =>
                          updateReview(rec, {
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
                            updateReview(rec, { reviewer_notes: e.target.value })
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
