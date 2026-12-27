import { useEffect, useId, useMemo, useRef, useState } from "react";
import { RefreshCw, TrendingDown, TrendingUp } from "lucide-react";
import {
  formatCompactSilver,
  formatHumanChartDate,
  formatSilver,
} from "../lib/i18n";
import type {
  Language,
  MarketHistoryResponse,
  PriceHistoryPoint,
} from "../types/pandora";

interface MarketPriceChartProps {
  language: Language;
  days: 7 | 30;
  onChangeDays: (days: 7 | 30) => void;
  selectedCity: string;
  onChangeCity: (city: string) => void;
  historyData: MarketHistoryResponse | null;
  loading: boolean;
  requested: boolean;
  onLoadHistory: () => void;
}

interface PlotPoint {
  x: number;
  y: number;
  point: PriceHistoryPoint;
}

const CHART_HEIGHT = 248;
const MARGIN = { top: 20, right: 16, bottom: 30, left: 56 };

/**
 * Generates a monotone cubic Hermite SVG path (Fritsch-Carlson) so the price
 * curve is smooth without ever overshooting peaks or dipping below zero.
 */
function buildMonotonePath(pts: PlotPoint[]): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) {
    return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  }

  const n = pts.length;
  const dx: number[] = new Array(n - 1);
  const dy: number[] = new Array(n - 1);
  const slope: number[] = new Array(n - 1);

  for (let i = 0; i < n - 1; i += 1) {
    dx[i] = pts[i + 1].x - pts[i].x;
    dy[i] = pts[i + 1].y - pts[i].y;
    slope[i] = dx[i] !== 0 ? dy[i] / dx[i] : 0;
  }

  const tangents: number[] = new Array(n);
  tangents[0] = slope[0];
  tangents[n - 1] = slope[n - 2];

  for (let i = 1; i < n - 1; i += 1) {
    if (slope[i - 1] * slope[i] <= 0) {
      tangents[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      tangents[i] = (w1 + w2) / (w1 / slope[i - 1] + w2 / slope[i]);
    }
  }

  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const seg = dx[i] / 3;
    const cp1x = pts[i].x + seg;
    const cp1y = pts[i].y + tangents[i] * seg;
    const cp2x = pts[i + 1].x - seg;
    const cp2y = pts[i + 1].y - tangents[i + 1] * seg;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${pts[i + 1].x.toFixed(1)} ${pts[i + 1].y.toFixed(1)}`;
  }
  return d;
}

function buildNiceTicks(minVal: number, maxVal: number, count = 4): number[] {
  const safeMin = Math.max(0, minVal);
  const safeMax = Math.max(safeMin + 1, maxVal);
  const range = safeMax - safeMin;
  const rawStep = range / Math.max(1, count - 1);
  const magnitude = Math.pow(10, Math.floor(Math.log10(rawStep || 1)));
  const normalized = rawStep / magnitude;
  const niceNorm =
    normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  const step = niceNorm * magnitude;
  const start = Math.max(0, Math.floor(safeMin / step) * step);
  const ticks: number[] = [];
  for (let i = 0; i < count; i += 1) {
    ticks.push(start + step * i);
  }
  while (ticks[ticks.length - 1] < safeMax && ticks.length < 6) {
    ticks.push(ticks[ticks.length - 1] + step);
  }
  return ticks;
}

export function MarketPriceChart({
  language,
  days,
  onChangeDays,
  selectedCity,
  onChangeCity,
  historyData,
  loading,
  requested,
  onLoadHistory,
}: MarketPriceChartProps) {
  const isEs = language === "es";
  const uid = useId().replace(/:/g, "");
  const containerRef = useRef<HTMLDivElement>(null);
  const [chartWidth, setChartWidth] = useState(460);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const next = Math.max(280, Math.round(el.clientWidth));
      setChartWidth(next);
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const points = useMemo<PriceHistoryPoint[]>(() => {
    if (!historyData) return [];
    const raw =
      selectedCity === "avg"
        ? historyData.aggregated
        : (historyData.series.find((s) => s.city === selectedCity)?.points ??
          []);
    return raw.filter((pt) => pt.avg_price > 0);
  }, [historyData, selectedCity]);

  useEffect(() => {
    setHoverIdx(null);
  }, [points.length, selectedCity, days]);

  const stats = useMemo(() => {
    if (points.length === 0) return null;
    const first = points[0].avg_price;
    const last = points[points.length - 1].avg_price;
    const deltaPct =
      points.length >= 2 && first > 0 ? ((last - first) / first) * 100 : null;
    let totalVol = 0;
    let weightedSum = 0;
    let weightTotal = 0;
    for (const p of points) {
      totalVol += p.item_count;
      const w = Math.max(1, p.item_count);
      weightedSum += p.avg_price * w;
      weightTotal += w;
    }
    const avgPrice = weightTotal > 0 ? Math.round(weightedSum / weightTotal) : last;
    return { deltaPct, totalVol, avgPrice, last };
  }, [points]);

  const geometry = useMemo(() => {
    const plotW = Math.max(120, chartWidth - MARGIN.left - MARGIN.right);
    const plotH = CHART_HEIGHT - MARGIN.top - MARGIN.bottom;
    if (points.length === 0) {
      return {
        plotW,
        plotH,
        yTicks: [] as { value: number; y: number }[],
        xTicks: [] as { idx: number; x: number; label: string }[],
        plotPts: [] as PlotPoint[],
        linePath: "",
        areaPath: "",
        maxVol: 1,
        barWidth: 8,
      };
    }

    const prices = points.map((p) => p.avg_price);
    const rawMin = Math.min(...prices);
    const rawMax = Math.max(...prices);
    const spread = rawMax - rawMin;
    const padLow = spread > 0 ? Math.max(0, rawMin - spread * 0.14) : Math.max(0, rawMin * 0.85);
    const padHigh = spread > 0 ? rawMax + spread * 0.12 : Math.max(100, rawMax * 1.15);

    const tickValues = buildNiceTicks(padLow, padHigh, 4);
    const domainMin = tickValues[0];
    const domainMax = tickValues[tickValues.length - 1];
    const domainSpan = Math.max(1, domainMax - domainMin);

    const mapY = (val: number) =>
      MARGIN.top + plotH - ((val - domainMin) / domainSpan) * plotH;

    const plotPts: PlotPoint[] = points.map((point, idx) => {
      const ratio =
        points.length === 1 ? 0.5 : idx / Math.max(1, points.length - 1);
      return {
        x: MARGIN.left + ratio * plotW,
        y: mapY(point.avg_price),
        point,
      };
    });

    const yTicks = tickValues.map((value) => ({ value, y: mapY(value) }));

    // Choose 4–5 evenly distributed X-axis ticks without crowding
    const desiredTicks = Math.min(points.length, chartWidth < 400 ? 4 : 5);
    const xTickIndices = new Set<number>();
    if (points.length === 1) {
      xTickIndices.add(0);
    } else {
      for (let i = 0; i < desiredTicks; i += 1) {
        const idx = Math.round((i / (desiredTicks - 1)) * (points.length - 1));
        xTickIndices.add(idx);
      }
    }
    const now = new Date();
    const xTicks = Array.from(xTickIndices)
      .sort((a, b) => a - b)
      .map((idx) => ({
        idx,
        x: plotPts[idx].x,
        label: formatHumanChartDate(points[idx].timestamp, language, "axis", now),
      }));

    const linePath = buildMonotonePath(plotPts);
    const baseY = MARGIN.top + plotH;
    const areaPath =
      plotPts.length >= 2
        ? `${linePath} L ${plotPts[plotPts.length - 1].x.toFixed(1)} ${baseY.toFixed(1)} L ${plotPts[0].x.toFixed(1)} ${baseY.toFixed(1)} Z`
        : "";

    const maxVol = Math.max(1, ...points.map((p) => p.item_count));
    const barWidth = Math.max(
      4,
      Math.min(18, Math.floor((plotW / Math.max(1, points.length)) * 0.42)),
    );

    return {
      plotW,
      plotH,
      yTicks,
      xTicks,
      plotPts,
      linePath,
      areaPath,
      maxVol,
      barWidth,
    };
  }, [points, chartWidth, language]);

  function handlePointerMove(clientX: number) {
    if (geometry.plotPts.length === 0 || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const localX = clientX - rect.left;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < geometry.plotPts.length; i += 1) {
      const dist = Math.abs(geometry.plotPts[i].x - localX);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    setHoverIdx(bestIdx);
  }

  const activePoint =
    hoverIdx !== null && geometry.plotPts[hoverIdx]
      ? geometry.plotPts[hoverIdx]
      : null;

  const seriesLabel =
    selectedCity === "avg"
      ? isEs
        ? "Media de ciudades"
        : "City average"
      : selectedCity;

  const tooltipFlipLeft =
    activePoint !== null && activePoint.x > chartWidth * 0.56;

  return (
    <div className="flex h-full flex-col">
      {/* Chart Header */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/[0.08] px-5 py-3.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <h3 className="text-[15px] font-semibold tracking-tight text-zinc-50">
            {isEs ? "Tendencia de precio" : "Price trend"}
          </h3>

          {stats && stats.deltaPct !== null && (
            <span
              className={`tabular-nums inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11.5px] font-semibold ${
                stats.deltaPct >= 0
                  ? "border-emerald-400/30 bg-emerald-400/12 text-[#6EE7B7]"
                  : "border-rose-400/30 bg-rose-400/12 text-[#FCA5A5]"
              }`}
            >
              {stats.deltaPct >= 0 ? (
                <TrendingUp className="h-3 w-3" />
              ) : (
                <TrendingDown className="h-3 w-3" />
              )}
              <span>
                {stats.deltaPct >= 0 ? "+" : ""}
                {stats.deltaPct.toFixed(1)}%
              </span>
            </span>
          )}

          {loading && points.length > 0 && (
            <RefreshCw className="h-3.5 w-3.5 animate-spin text-sky-400" />
          )}
        </div>

        <div className="flex items-center gap-2">
          {historyData && historyData.series.length > 0 && (
            <select
              value={selectedCity}
              onChange={(e) => onChangeCity(e.target.value)}
              aria-label={isEs ? "Serie de ciudad" : "City series"}
              className="wl-input rounded-lg px-2.5 py-1 text-[12px]"
            >
              <option value="avg">
                {isEs ? "Media" : "Average"}
              </option>
              {historyData.series.map((s) => (
                <option key={s.city} value={s.city}>
                  {s.city}
                </option>
              ))}
            </select>
          )}

          <div className="flex rounded-lg border border-white/[0.08] bg-[#0B0E14] p-0.5">
            {([7, 30] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => onChangeDays(d)}
                className={`tabular-nums rounded-md px-2.5 py-1 text-[11.5px] font-semibold transition-colors ${
                  days === d
                    ? "bg-zinc-100 text-zinc-950"
                    : "text-zinc-400 hover:text-zinc-100"
                }`}
              >
                {d}D
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Fixed-height Chart Stage (zero layout jump across states) */}
      <div
        ref={containerRef}
        className="relative w-full select-none px-2 pt-3 pb-2"
        style={{ height: CHART_HEIGHT + 20 }}
      >
        {points.length > 0 ? (
          <div
            className={`relative h-full w-full transition-opacity duration-200 ${
              loading ? "opacity-55" : "opacity-100"
            }`}
            onMouseMove={(e) => handlePointerMove(e.clientX)}
            onMouseLeave={() => setHoverIdx(null)}
            onTouchMove={(e) => {
              if (e.touches[0]) handlePointerMove(e.touches[0].clientX);
            }}
            onTouchEnd={() => setHoverIdx(null)}
          >
            <svg
              width={chartWidth}
              height={CHART_HEIGHT}
              viewBox={`0 0 ${chartWidth} ${CHART_HEIGHT}`}
              className="block overflow-visible"
              role="img"
              aria-label={isEs ? "Gráfico de historial de precios" : "Price history chart"}
            >
              <defs>
                <linearGradient id={`line-${uid}`} x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor="#38BDF8" />
                  <stop offset="100%" stopColor="#34D399" />
                </linearGradient>
                <linearGradient id={`area-${uid}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.24" />
                  <stop offset="65%" stopColor="#34D399" stopOpacity="0.06" />
                  <stop offset="100%" stopColor="#34D399" stopOpacity="0" />
                </linearGradient>
                <filter
                  id={`glow-${uid}`}
                  x="-10%"
                  y="-20%"
                  width="120%"
                  height="150%"
                >
                  <feDropShadow
                    dx="0"
                    dy="2"
                    stdDeviation="3"
                    floodColor="#38BDF8"
                    floodOpacity="0.26"
                  />
                </filter>
              </defs>

              {/* Horizontal Gridlines + Y-axis labels */}
              {geometry.yTicks.map((tick, idx) => (
                <g key={`y-${idx}`}>
                  <line
                    x1={MARGIN.left}
                    y1={tick.y}
                    x2={chartWidth - MARGIN.right}
                    y2={tick.y}
                    stroke={
                      idx === 0
                        ? "rgba(255,255,255,0.11)"
                        : "rgba(255,255,255,0.06)"
                    }
                    strokeDasharray={idx === 0 ? undefined : "3 4"}
                  />
                  <text
                    x={MARGIN.left - 10}
                    y={tick.y + 4}
                    textAnchor="end"
                    fill="#A1A1AA"
                    fontSize="11"
                    fontWeight="500"
                    className="tabular-nums"
                  >
                    {formatCompactSilver(tick.value, language)}
                  </text>
                </g>
              ))}

              {/* Subtle Volume Bars along Baseline */}
              {geometry.plotPts.map((pt, idx) => {
                if (pt.point.item_count <= 0) return null;
                const h = Math.max(
                  2,
                  (pt.point.item_count / geometry.maxVol) *
                    (geometry.plotH * 0.24),
                );
                const y = MARGIN.top + geometry.plotH - h;
                const active = hoverIdx === idx;
                return (
                  <rect
                    key={`vol-${idx}`}
                    x={pt.x - geometry.barWidth / 2}
                    y={y}
                    width={geometry.barWidth}
                    height={h}
                    rx={2}
                    fill={
                      active
                        ? "rgba(56,189,248,0.34)"
                        : "rgba(56,189,248,0.12)"
                    }
                  />
                );
              })}

              {/* Area Fill */}
              {geometry.areaPath && (
                <path d={geometry.areaPath} fill={`url(#area-${uid})`} />
              )}

              {/* Single-point reference line */}
              {geometry.plotPts.length === 1 && (
                <line
                  x1={MARGIN.left}
                  y1={geometry.plotPts[0].y}
                  x2={chartWidth - MARGIN.right}
                  y2={geometry.plotPts[0].y}
                  stroke="#38BDF8"
                  strokeOpacity="0.45"
                  strokeDasharray="4 4"
                />
              )}

              {/* Smooth Price Curve */}
              {geometry.plotPts.length >= 2 && (
                <path
                  d={geometry.linePath}
                  fill="none"
                  stroke={`url(#line-${uid})`}
                  strokeWidth="2.3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  filter={`url(#glow-${uid})`}
                />
              )}

              {/* Subtle data nodes for 7D or short series */}
              {geometry.plotPts.length <= 10 &&
                geometry.plotPts.map((pt, idx) => (
                  <circle
                    key={`node-${idx}`}
                    cx={pt.x}
                    cy={pt.y}
                    r={hoverIdx === idx ? 4.5 : 2.6}
                    fill={hoverIdx === idx ? "#7DD3FC" : "#38BDF8"}
                    stroke="#121721"
                    strokeWidth="1.5"
                  />
                ))}

              {/* Interactive Crosshair + Active Point Halo */}
              {activePoint && (
                <g pointerEvents="none">
                  <line
                    x1={activePoint.x}
                    y1={MARGIN.top}
                    x2={activePoint.x}
                    y2={MARGIN.top + geometry.plotH}
                    stroke="rgba(255,255,255,0.22)"
                    strokeDasharray="3 3"
                  />
                  <line
                    x1={MARGIN.left}
                    y1={activePoint.y}
                    x2={chartWidth - MARGIN.right}
                    y2={activePoint.y}
                    stroke="rgba(56,189,248,0.22)"
                    strokeDasharray="2 4"
                  />
                  <circle
                    cx={activePoint.x}
                    cy={activePoint.y}
                    r={10}
                    fill="#38BDF8"
                    fillOpacity="0.18"
                  />
                  <circle
                    cx={activePoint.x}
                    cy={activePoint.y}
                    r={4.5}
                    fill="#34D399"
                    stroke="#0B0E14"
                    strokeWidth="2"
                  />
                </g>
              )}

              {/* X-axis Human Date Labels */}
              {geometry.xTicks.map((tick, idx) => {
                const anchor =
                  geometry.xTicks.length === 1
                    ? "middle"
                    : idx === 0
                      ? "start"
                      : idx === geometry.xTicks.length - 1
                        ? "end"
                        : "middle";
                return (
                  <text
                    key={`x-${tick.idx}`}
                    x={tick.x}
                    y={CHART_HEIGHT - 8}
                    textAnchor={anchor}
                    fill="#A1A1AA"
                    fontSize="11"
                    fontWeight="500"
                  >
                    {tick.label}
                  </text>
                );
              })}
            </svg>

            {/* Floating Hover Tooltip */}
            {activePoint && (
              <div
                style={{
                  left: tooltipFlipLeft
                    ? Math.max(10, activePoint.x - 184)
                    : Math.min(chartWidth - 186, activePoint.x + 14),
                  top: Math.max(8, Math.min(CHART_HEIGHT - 104, activePoint.y - 44)),
                }}
                className="pointer-events-none absolute z-20 w-[172px] rounded-xl border border-white/[0.12] bg-[#121721]/96 px-3 py-2.5 shadow-[0_14px_34px_rgba(0,0,0,0.65)] backdrop-blur-xl"
              >
                <div className="text-[11.5px] font-semibold text-zinc-100">
                  {formatHumanChartDate(
                    activePoint.point.timestamp,
                    language,
                    "tooltip",
                  )}
                </div>
                <div className="mt-0.5 truncate text-[10.5px] text-zinc-400">
                  {seriesLabel}
                </div>
                <div className="tabular-nums mt-2 text-[15px] font-bold leading-none text-amber-300">
                  {formatSilver(activePoint.point.avg_price, language)}
                  <span className="ml-1 text-[10.5px] font-medium text-zinc-400">
                    {isEs ? "plata" : "silver"}
                  </span>
                </div>
                <div className="tabular-nums mt-1.5 flex items-center justify-between border-t border-white/[0.08] pt-1.5 text-[11px] text-zinc-300">
                  <span className="text-zinc-400">
                    {isEs ? "Volumen" : "Volume"}
                  </span>
                  <span className="font-semibold text-zinc-100">
                    {formatSilver(activePoint.point.item_count, language)}{" "}
                    {isEs ? "uds." : "units"}
                  </span>
                </div>
              </div>
            )}
          </div>
        ) : (
          /* Fixed-height calm loading / on-demand / empty state (zero layout jump) */
          <div className="relative flex h-full w-full flex-col items-center justify-center overflow-hidden rounded-lg px-4 text-center">
            {/* Faint subtle horizontal chart guide lines */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-6 inset-y-8 flex flex-col justify-between opacity-35"
            >
              <div className="border-t border-dashed border-white/[0.09]" />
              <div className="border-t border-dashed border-white/[0.09]" />
              <div className="border-t border-dashed border-white/[0.09]" />
              <div className="border-t border-white/[0.12]" />
            </div>

            {loading ? (
              <div className="relative z-10 flex items-center gap-2 text-[13px] text-zinc-300">
                <RefreshCw className="h-4 w-4 animate-spin text-sky-400" />
                <span>
                  {isEs ? "Cargando histórico..." : "Loading price history..."}
                </span>
              </div>
            ) : !requested ? (
              <div className="relative z-10 space-y-2.5">
                <p className="text-[12.5px] text-zinc-400">
                  {isEs
                    ? `Evolución de precio (${days} días)`
                    : `Price trend (${days} days)`}
                </p>
                <button
                  type="button"
                  onClick={onLoadHistory}
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12.5px]"
                >
                  <TrendingUp className="h-3.5 w-3.5 text-sky-400" />
                  <span>{isEs ? "Cargar gráfico" : "Load chart"}</span>
                </button>
              </div>
            ) : (
              <div className="relative z-10 space-y-2.5">
                <p className="text-[12.5px] text-zinc-400">
                  {historyData?.rate_limited
                    ? isEs
                      ? "Pausa breve en histórico. Reintenta en unos segundos."
                      : "Brief pause on history. Retry in a few seconds."
                    : isEs
                      ? "Sin registros históricos recientes."
                      : "No recent price history."}
                </p>
                <button
                  type="button"
                  onClick={onLoadHistory}
                  className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12px]"
                >
                  <RefreshCw className="h-3.5 w-3.5 text-sky-400" />
                  <span>{isEs ? "Reintentar" : "Retry"}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Subtle Footer Summary Strip */}
      {stats && points.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] px-5 py-2.5 text-[12px] text-zinc-400">
          <div className="tabular-nums">
            {isEs ? "Media del periodo:" : "Period avg:"}{" "}
            <span className="font-semibold text-zinc-100">
              {formatSilver(stats.avgPrice, language)}
            </span>
          </div>
          <div className="tabular-nums">
            {isEs ? "Volumen:" : "Volume:"}{" "}
            <span className="font-semibold text-zinc-200">
              {formatSilver(stats.totalVol, language)}{" "}
              {isEs ? "uds." : "units"}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
