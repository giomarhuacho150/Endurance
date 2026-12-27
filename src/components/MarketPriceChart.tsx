import { useEffect, useMemo, useRef, useState } from "react";
import {
  AreaSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  TickMarkType,
  createChart,
  type AreaData,
  type HistogramData,
  type IChartApi,
  type ISeriesApi,
  type LineData,
  type MouseEventParams,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { GitCompare, RefreshCw, TrendingDown, TrendingUp } from "lucide-react";
import {
  formatCompactSilver,
  formatSilver,
  parseUtcDate,
} from "../lib/i18n";
import type {
  Language,
  MarketHistoryResponse,
  PriceHistoryPoint,
} from "../types/pandora";

export type MarketTimeframe = "24H" | "7D" | "30D";

export const TIMEFRAME_OPTIONS: readonly {
  id: MarketTimeframe;
  days: number;
  timeScale: 1 | 6 | 24;
}[] = [
  { id: "24H", days: 1, timeScale: 1 },
  { id: "7D", days: 7, timeScale: 6 },
  { id: "30D", days: 30, timeScale: 24 },
];

interface MarketPriceChartProps {
  language: Language;
  timeframe: MarketTimeframe;
  onChangeTimeframe: (tf: MarketTimeframe) => void;
  selectedCity: string;
  onChangeCity: (city: string) => void;
  compareCity: string;
  onChangeCompareCity: (city: string) => void;
  historyData: MarketHistoryResponse | null;
  loading: boolean;
  requested: boolean;
  onLoadHistory: () => void;
}

interface NormalizedPoint {
  time: UTCTimestamp;
  price: number;
  volume: number;
}

interface LegendSnapshot {
  timeSec: number | null;
  primaryPrice: number | null;
  volume: number | null;
  deltaPct: number | null;
  comparePrice: number | null;
}

const CHART_HEIGHT = 276;
const PRIMARY_COLOR = "#E4E4E7";
const COMPARE_CITY_COLOR = "#A1A1AA";
const COMPARE_BM_COLOR = "#D4B475";

const MONTHS_ES = [
  "Ene",
  "Feb",
  "Mar",
  "Abr",
  "May",
  "Jun",
  "Jul",
  "Ago",
  "Sep",
  "Oct",
  "Nov",
  "Dic",
] as const;

const MONTHS_EN = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function normalizeHistorySeries(points: PriceHistoryPoint[]): NormalizedPoint[] {
  const byTime = new Map<number, NormalizedPoint>();
  for (const pt of points) {
    if (!pt || pt.avg_price <= 0) continue;
    const dt = parseUtcDate(pt.timestamp);
    if (!dt) continue;
    const sec = Math.floor(dt.getTime() / 1000);
    if (!Number.isFinite(sec) || sec <= 0) continue;
    byTime.set(sec, {
      time: sec as UTCTimestamp,
      price: Math.round(pt.avg_price),
      volume: Math.max(0, Math.round(pt.item_count)),
    });
  }
  return Array.from(byTime.values()).sort(
    (a, b) => (a.time as number) - (b.time as number),
  );
}

function formatAxisTick(
  time: Time,
  tickMarkType: TickMarkType,
  language: Language,
  timeframe: MarketTimeframe,
): string {
  if (typeof time !== "number") return String(time);
  const dt = new Date(time * 1000);
  if (Number.isNaN(dt.getTime())) return "";
  const months = language === "es" ? MONTHS_ES : MONTHS_EN;
  const day = dt.getDate();
  const mon = months[dt.getMonth()];
  const hh = String(dt.getHours()).padStart(2, "0");
  const mm = String(dt.getMinutes()).padStart(2, "0");

  if (timeframe === "24H") {
    if (tickMarkType === TickMarkType.DayOfMonth || (hh === "00" && mm === "00")) {
      return language === "es" ? `${day} ${mon}` : `${mon} ${day}`;
    }
    return `${hh}:${mm}`;
  }

  if (timeframe === "7D") {
    if (tickMarkType === TickMarkType.Time) {
      return `${hh}:${mm}`;
    }
    return language === "es" ? `${day} ${mon}` : `${mon} ${day}`;
  }

  return language === "es" ? `${day} ${mon}` : `${mon} ${day}`;
}

function formatCrosshairTime(
  timeSec: number,
  language: Language,
  timeframe: MarketTimeframe,
): string {
  const dt = new Date(timeSec * 1000);
  if (Number.isNaN(dt.getTime())) return "";
  const months = language === "es" ? MONTHS_ES : MONTHS_EN;
  const day = dt.getDate();
  const mon = months[dt.getMonth()];
  const datePart = language === "es" ? `${day} ${mon}` : `${mon} ${day}`;
  if (timeframe === "30D") {
    return datePart;
  }
  const hh = String(dt.getHours()).padStart(2, "0");
  const mm = String(dt.getMinutes()).padStart(2, "0");
  return `${datePart} · ${hh}:${mm}`;
}

function getSeriesPoints(
  historyData: MarketHistoryResponse | null,
  cityKey: string,
): NormalizedPoint[] {
  if (!historyData || !cityKey) return [];
  const raw =
    cityKey === "avg"
      ? historyData.aggregated
      : (historyData.series.find((s) => s.city === cityKey)?.points ?? []);
  return normalizeHistorySeries(raw);
}

export function MarketPriceChart({
  language,
  timeframe,
  onChangeTimeframe,
  selectedCity,
  onChangeCity,
  compareCity,
  onChangeCompareCity,
  historyData,
  loading,
  requested,
  onLoadHistory,
}: MarketPriceChartProps) {
  const isEs = language === "es";
  const stageRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const primarySeriesRef = useRef<ISeriesApi<"Area"> | null>(null);
  const compareSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);

  const primaryPoints = useMemo(
    () => getSeriesPoints(historyData, selectedCity),
    [historyData, selectedCity],
  );

  const effectiveCompareCity =
    compareCity && compareCity !== selectedCity ? compareCity : "";

  const comparePoints = useMemo(
    () => getSeriesPoints(historyData, effectiveCompareCity),
    [historyData, effectiveCompareCity],
  );

  const compareColor =
    effectiveCompareCity === "Black Market"
      ? COMPARE_BM_COLOR
      : COMPARE_CITY_COLOR;

  const primaryByTimeRef = useRef<Map<number, NormalizedPoint>>(new Map());
  const compareByTimeRef = useRef<Map<number, NormalizedPoint>>(new Map());
  const firstPrimaryPriceRef = useRef<number | null>(null);
  const maxVolumeRef = useRef<number>(0);

  useMemo(() => {
    const pMap = new Map<number, NormalizedPoint>();
    let maxV = 0;
    for (const pt of primaryPoints) {
      pMap.set(pt.time as number, pt);
      if (pt.volume > maxV) maxV = pt.volume;
    }
    primaryByTimeRef.current = pMap;
    firstPrimaryPriceRef.current = primaryPoints[0]?.price ?? null;
    maxVolumeRef.current = maxV;

    const cMap = new Map<number, NormalizedPoint>();
    for (const pt of comparePoints) cMap.set(pt.time as number, pt);
    compareByTimeRef.current = cMap;
  }, [primaryPoints, comparePoints]);

  const stats = useMemo(() => {
    if (primaryPoints.length === 0) return null;
    const first = primaryPoints[0].price;
    const last = primaryPoints[primaryPoints.length - 1].price;
    const deltaPct =
      primaryPoints.length >= 2 && first > 0
        ? ((last - first) / first) * 100
        : null;
    let totalVol = 0;
    let weightedSum = 0;
    let weightTotal = 0;
    for (const p of primaryPoints) {
      totalVol += p.volume;
      const w = Math.max(1, p.volume);
      weightedSum += p.price * w;
      weightTotal += w;
    }
    const avgPrice =
      weightTotal > 0 ? Math.round(weightedSum / weightTotal) : last;
    return {
      deltaPct,
      totalVol,
      avgPrice,
      last,
      lastTime: primaryPoints[primaryPoints.length - 1].time as number,
      lastVolume: primaryPoints[primaryPoints.length - 1].volume,
    };
  }, [primaryPoints]);

  const latestComparePrice =
    comparePoints.length > 0
      ? comparePoints[comparePoints.length - 1].price
      : null;

  const [hovered, setHovered] = useState<LegendSnapshot | null>(null);

  // Reset hovered readout when series/timeframe switches
  useEffect(() => {
    setHovered(null);
  }, [selectedCity, effectiveCompareCity, timeframe, historyData?.item_id]);

  const hasChartData = primaryPoints.length > 0;

  // Mount & cleanly dispose TradingView lightweight-charts instance + ResizeObserver
  useEffect(() => {
    const container = stageRef.current;
    if (!container || !hasChartData) {
      return;
    }

    const chart = createChart(container, {
      width: Math.max(260, container.clientWidth),
      height: CHART_HEIGHT,
      layout: {
        background: { type: ColorType.Solid, color: "#111113" },
        textColor: "#A1A1AA",
        fontFamily:
          '"Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        fontSize: 11,
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: "rgba(255, 255, 255, 0.04)" },
        horzLines: { color: "rgba(255, 255, 255, 0.06)" },
      },
      crosshair: {
        mode: CrosshairMode.Magnet,
        vertLine: {
          color: "rgba(255, 255, 255, 0.24)",
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: "#232327",
        },
        horzLine: {
          color: "rgba(255, 255, 255, 0.22)",
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: "#232327",
        },
      },
      rightPriceScale: {
        borderColor: "rgba(255, 255, 255, 0.08)",
        scaleMargins: { top: 0.14, bottom: 0.24 },
      },
      timeScale: {
        borderColor: "rgba(255, 255, 255, 0.08)",
        timeVisible: timeframe !== "30D",
        secondsVisible: false,
        rightOffset: 2,
        fixLeftEdge: true,
        fixRightEdge: true,
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: false,
      },
      handleScale: {
        mouseWheel: true,
        pinch: true,
        axisPressedMouseMove: true,
      },
      localization: {
        priceFormatter: (price: number) =>
          formatCompactSilver(Math.max(0, price), language),
        timeFormatter: (time: Time) =>
          typeof time === "number"
            ? formatCrosshairTime(time, language, timeframe)
            : String(time),
      },
    });

    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "",
      lastValueVisible: false,
      priceLineVisible: false,
      autoscaleInfoProvider: () => {
        const maxV = maxVolumeRef.current;
        // Keep sparse low-volume trades proportionate (low subtle ticks instead of full-height blocks).
        const ceiling =
          maxV <= 0
            ? 10
            : maxV <= 3
              ? Math.max(maxV * 3.5, 10)
              : maxV <= 10
                ? Math.max(maxV * 2.2, 16)
                : maxV * 1.4;
        return {
          priceRange: {
            minValue: 0,
            maxValue: ceiling,
          },
        };
      },
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.83, bottom: 0 },
    });

    const primarySeries = chart.addSeries(AreaSeries, {
      lineColor: PRIMARY_COLOR,
      topColor: "rgba(244, 244, 245, 0.14)",
      bottomColor: "rgba(244, 244, 245, 0.0)",
      lineWidth: 2,
      crosshairMarkerVisible: true,
      crosshairMarkerRadius: 4,
      crosshairMarkerBorderColor: "#09090B",
      crosshairMarkerBackgroundColor: PRIMARY_COLOR,
      priceLineVisible: true,
      priceLineColor: "rgba(244, 244, 245, 0.28)",
      priceLineStyle: LineStyle.Dashed,
      lastValueVisible: true,
    });

    const compareSeries = chart.addSeries(LineSeries, {
      color: COMPARE_CITY_COLOR,
      lineWidth: 2,
      crosshairMarkerVisible: true,
      crosshairMarkerRadius: 3.5,
      crosshairMarkerBorderColor: "#09090B",
      crosshairMarkerBackgroundColor: COMPARE_CITY_COLOR,
      priceLineVisible: false,
      lastValueVisible: true,
    });

    const handleCrosshairMove = (param: MouseEventParams<Time>) => {
      if (!param.point || param.time === undefined || typeof param.time !== "number") {
        setHovered(null);
        return;
      }
      const timeSec = param.time;
      const pPt = primaryByTimeRef.current.get(timeSec);
      const cPt = compareByTimeRef.current.get(timeSec);

      const pSeriesVal = param.seriesData.get(primarySeries) as
        | { value?: number }
        | undefined;
      const cSeriesVal = param.seriesData.get(compareSeries) as
        | { value?: number }
        | undefined;

      const primaryPrice =
        pPt?.price ??
        (typeof pSeriesVal?.value === "number"
          ? Math.round(pSeriesVal.value)
          : null);
      const comparePrice =
        cPt?.price ??
        (typeof cSeriesVal?.value === "number"
          ? Math.round(cSeriesVal.value)
          : null);
      const firstPrice = firstPrimaryPriceRef.current;
      const deltaPct =
        primaryPrice !== null && firstPrice !== null && firstPrice > 0
          ? ((primaryPrice - firstPrice) / firstPrice) * 100
          : null;

      setHovered({
        timeSec,
        primaryPrice,
        volume: pPt?.volume ?? null,
        deltaPct,
        comparePrice,
      });
    };

    chart.subscribeCrosshairMove(handleCrosshairMove);

    chartRef.current = chart;
    primarySeriesRef.current = primarySeries;
    compareSeriesRef.current = compareSeries;
    volumeSeriesRef.current = volumeSeries;

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect.width ?? container.clientWidth;
        if (width > 0) {
          chart.applyOptions({
            width: Math.max(260, Math.round(width)),
            height: CHART_HEIGHT,
          });
        }
      });
      observer.observe(container);
    }

    return () => {
      chart.unsubscribeCrosshairMove(handleCrosshairMove);
      observer?.disconnect();
      chart.remove();
      chartRef.current = null;
      primarySeriesRef.current = null;
      compareSeriesRef.current = null;
      volumeSeriesRef.current = null;
    };
    // Only recreate chart instance when container transitions empty <-> populated.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasChartData]);

  // Synchronize localization, axis formatting, colors & series data without recreating canvas
  useEffect(() => {
    const chart = chartRef.current;
    const primarySeries = primarySeriesRef.current;
    const compareSeries = compareSeriesRef.current;
    const volumeSeries = volumeSeriesRef.current;
    if (!chart || !primarySeries || !compareSeries || !volumeSeries) return;

    chart.applyOptions({
      localization: {
        priceFormatter: (price: number) =>
          formatCompactSilver(Math.max(0, price), language),
        timeFormatter: (time: Time) =>
          typeof time === "number"
            ? formatCrosshairTime(time, language, timeframe)
            : String(time),
      },
      timeScale: {
        timeVisible: timeframe !== "30D",
        secondsVisible: false,
        tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) =>
          formatAxisTick(time, tickMarkType, language, timeframe),
      },
    });

    compareSeries.applyOptions({
      color: compareColor,
      crosshairMarkerBackgroundColor: compareColor,
      visible: comparePoints.length > 0,
    });

    const areaData: AreaData<Time>[] = primaryPoints.map((pt) => ({
      time: pt.time,
      value: pt.price,
    }));
    const volData: HistogramData<Time>[] = primaryPoints.map((pt, idx) => {
      const prev = idx > 0 ? primaryPoints[idx - 1].price : pt.price;
      const isUp = pt.price >= prev;
      return {
        time: pt.time,
        value: pt.volume,
        color: isUp
          ? "rgba(244, 244, 245, 0.16)"
          : "rgba(161, 161, 170, 0.11)",
      };
    });
    const cmpData: LineData<Time>[] = comparePoints.map((pt) => ({
      time: pt.time,
      value: pt.price,
    }));

    primarySeries.setData(areaData);
    volumeSeries.setData(volData);
    compareSeries.setData(cmpData);
    chart.timeScale().fitContent();
    // Prevent very sparse series (2-10 points) from stretching histogram bars into oversized blocks.
    if (primaryPoints.length > 0 && primaryPoints.length < 12) {
      chart.timeScale().applyOptions({
        barSpacing: Math.min(26, Math.max(12, Math.floor(320 / (primaryPoints.length + 3)))),
      });
    }
  }, [primaryPoints, comparePoints, compareColor, language, timeframe]);

  const primaryLabel =
    selectedCity === "avg" ? (isEs ? "Media" : "Average") : selectedCity;

  const compareLabel =
    effectiveCompareCity === "avg"
      ? isEs
        ? "Media"
        : "Average"
      : effectiveCompareCity;

  const availableCities = useMemo(() => {
    const cities = (historyData?.series ?? [])
      .filter((s) => s.points.some((p) => p.avg_price > 0))
      .map((s) => s.city);
    // Keep Black Market & major cities neatly sorted
    return Array.from(new Set(cities));
  }, [historyData]);

  const compareOptions = useMemo(() => {
    const opts: { value: string; label: string }[] = [];
    if (selectedCity !== "avg" && (historyData?.aggregated.length ?? 0) > 0) {
      opts.push({ value: "avg", label: isEs ? "Media" : "Average" });
    }
    for (const city of availableCities) {
      if (city !== selectedCity) {
        opts.push({ value: city, label: city });
      }
    }
    return opts;
  }, [availableCities, selectedCity, historyData?.aggregated.length, isEs]);

  const legendPrice = hovered?.primaryPrice ?? stats?.last ?? null;
  const legendVolume = hovered?.volume ?? stats?.lastVolume ?? null;
  const legendDelta = hovered ? hovered.deltaPct : stats?.deltaPct ?? null;
  const legendTime = hovered?.timeSec ?? stats?.lastTime ?? null;
  const legendComparePrice = hovered
    ? hovered.comparePrice
    : latestComparePrice;

  return (
    <div className="flex h-full flex-col">
      {/* Chart Header */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/[0.08] px-4 py-3 sm:px-5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="text-[15px] font-semibold tracking-tight text-zinc-50">
            {isEs ? "Tendencia de precio" : "Price trend"}
          </h3>

          {stats && stats.deltaPct !== null && (
            <span
              className={`tabular-nums inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11.5px] font-semibold ${
                stats.deltaPct >= 0
                  ? "border-[#52B788]/30 bg-[#52B788]/10 text-[#52B788]"
                  : "border-[#D9535F]/30 bg-[#D9535F]/10 text-[#D9535F]"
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

          {loading && hasChartData && (
            <RefreshCw className="h-3.5 w-3.5 animate-spin text-zinc-400" />
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {availableCities.length > 0 && (
            <select
              value={selectedCity}
              onChange={(e) => {
                const next = e.target.value;
                onChangeCity(next);
                if (next === compareCity) {
                  onChangeCompareCity("");
                }
              }}
              aria-label={isEs ? "Ciudad principal" : "Primary city"}
              className="wl-input rounded-lg px-2 py-1 text-[12px]"
            >
              <option value="avg">{isEs ? "Media" : "Average"}</option>
              {availableCities.map((city) => (
                <option key={city} value={city}>
                  {city}
                </option>
              ))}
            </select>
          )}

          {compareOptions.length > 0 && (
            <div className="relative flex items-center">
              <GitCompare className="pointer-events-none absolute left-2 h-3 w-3 text-zinc-400" />
              <select
                value={effectiveCompareCity}
                onChange={(e) => onChangeCompareCity(e.target.value)}
                aria-label={isEs ? "Comparar ciudad" : "Compare city"}
                className="wl-input rounded-lg py-1 pr-2 pl-6 text-[12px]"
              >
                <option value="">
                  {isEs ? "Comparar..." : "Compare..."}
                </option>
                {compareOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex rounded-lg border border-white/[0.08] bg-[#09090B] p-0.5">
            {TIMEFRAME_OPTIONS.map((tf) => (
              <button
                key={tf.id}
                type="button"
                onClick={() => onChangeTimeframe(tf.id)}
                className={`tabular-nums rounded-md px-2 py-1 text-[11.5px] font-semibold transition-colors ${
                  timeframe === tf.id
                    ? "bg-zinc-100 text-zinc-950"
                    : "text-zinc-400 hover:text-zinc-100"
                }`}
              >
                {tf.id}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Compact Top Legend Bar (60 FPS crosshair readout) */}
      {hasChartData && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-white/[0.06] bg-[#0D0D10]/80 px-4 py-2 text-[12px] sm:px-5">
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
            <span className="inline-flex items-center gap-1.5">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: PRIMARY_COLOR }}
              />
              <span className="font-medium text-zinc-300">{primaryLabel}</span>
              <span className="tabular-nums font-bold text-[#D4B475]">
                {legendPrice !== null
                  ? formatSilver(legendPrice, language)
                  : "—"}
              </span>
            </span>

            {legendDelta !== null && (
              <span
                className={`tabular-nums text-[11.5px] font-semibold ${
                  legendDelta >= 0 ? "text-[#52B788]" : "text-[#D9535F]"
                }`}
              >
                {legendDelta >= 0 ? "+" : ""}
                {legendDelta.toFixed(1)}%
              </span>
            )}

            {legendVolume !== null && (
              <span className="tabular-nums text-[11.5px] text-zinc-400">
                {isEs ? "Vol:" : "Vol:"}{" "}
                <strong className="font-semibold text-zinc-200">
                  {formatSilver(legendVolume, language)}
                </strong>
              </span>
            )}

            {effectiveCompareCity && (
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: compareColor }}
                />
                <span className="font-medium text-zinc-300">
                  {compareLabel}
                </span>
                <span className="tabular-nums font-semibold text-zinc-100">
                  {legendComparePrice !== null
                    ? formatSilver(legendComparePrice, language)
                    : "—"}
                </span>
              </span>
            )}
          </div>

          {legendTime !== null && (
            <span className="tabular-nums text-[11.5px] text-zinc-400">
              {formatCrosshairTime(legendTime, language, timeframe)}
            </span>
          )}
        </div>
      )}

      {/* TradingView Lightweight-Charts Stage */}
      <div
        className="relative w-full select-none"
        style={{ height: CHART_HEIGHT }}
      >
        {hasChartData ? (
          <div
            ref={stageRef}
            className={`h-full w-full transition-opacity duration-200 ${
              loading ? "opacity-55" : "opacity-100"
            }`}
          />
        ) : (
          <div className="relative flex h-full w-full flex-col items-center justify-center overflow-hidden px-4 text-center">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-6 inset-y-8 flex flex-col justify-between opacity-35"
            >
              <div className="border-t border-dashed border-white/[0.09]" />
              <div className="border-t border-dashed border-white/[0.09]" />
              <div className="border-t border-dashed border-white/[0.09]" />
              <div className="border-t border-white/[0.12]" />
            </div>

            {loading || !requested ? (
              <div className="relative z-10 flex items-center gap-2 text-[13px] text-zinc-300">
                <RefreshCw className="h-4 w-4 animate-spin text-zinc-400" />
                <span>
                  {isEs ? "Cargando histórico..." : "Loading price history..."}
                </span>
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
                  <RefreshCw className="h-3.5 w-3.5 text-zinc-400" />
                  <span>{isEs ? "Reintentar" : "Retry"}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Subtle Footer Summary Strip */}
      {stats && hasChartData && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] px-4 py-2.5 text-[12px] text-zinc-400 sm:px-5">
          <div className="tabular-nums">
            {isEs ? "Media del periodo:" : "Period avg:"}{" "}
            <span className="font-semibold text-zinc-100">
              {formatSilver(stats.avgPrice, language)}
            </span>
          </div>
          <div className="tabular-nums">
            {isEs ? "Volumen total:" : "Total volume:"}{" "}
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
