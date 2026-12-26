import { DashPathEffect, Group, Path, type SkFont } from "@shopify/react-native-skia";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, type ReactNode } from "react";
import { useAnimatedReaction, useDerivedValue, type SharedValue } from "react-native-reanimated";
import type { ChartEngineLayout } from "../core/useLiveChartEngine";
import type { ChartPadding } from "../draw/line";
import { usePathBuilder } from "../hooks/usePathBuilder";
import type { ClosedHours } from "../math/closedHours";
import {
  bollingerBand,
  exponentialAverage,
  firstAfter,
  indicatorHistory,
  indicatorSeries,
  setFormingPrice,
  simpleAverage,
  volumeWeightedAverage,
  type IndicatorFormula,
  type IndicatorMemory,
  type IndicatorPoint,
  type IndicatorPrices,
  type IndicatorReadouts,
} from "../math/indicators";
import type { IndicatorPanelArea, SetIndicatorPanel } from "../hooks/useIndicatorPanels";
import { toAxisUnits } from "../math/priceScale";
import { buildReferenceLineSeriesPoints } from "../math/referenceLineSeries";
import { seriesCandleWidth } from "../math/seriesCandles";
import type {
  BollingerBandsProps,
  CandleMetrics,
  CandlePoint,
  IndicatorPrice,
  IndicatorProps,
  IndicatorValue,
  LiveChartPalette,
  LiveChartPoint,
  MovingAverageProps,
  PriceScaleMode,
  SeriesConfig,
  VwapProps,
} from "../types";

/**
 * Lowest and highest visible value of each indicator, by its id. Prices when the axis
 * measures from its left edge, so that nothing changes here while that edge moves.
 */
export type IndicatorRanges = Record<string, number[]>;

/** What an indicator's values are drawn against: the price plot or a panel. */
export interface IndicatorScale {
  /** The panel's id, or `null` on the price plot. */
  panel: string | null;
  ranges: SharedValue<IndicatorRanges>;
  /** The panel's own ends. `null` follows the price axis. */
  bounds: SharedValue<{ min: number; max: number }> | null;
  padding: SharedValue<ChartPadding>;
  clip: SharedValue<{ x: number; y: number; width: number; height: number }>;
}

/** The prices an indicator reads. */
interface IndicatorSource {
  prices: SharedValue<IndicatorPrices>;
  /** The panel these were picked for: its prices are not in the units of the price axis. */
  panel: string | null;
  /** Set when these are prices and the axis they are drawn on measures from its left edge. */
  units?: VisibleUnits;
}

interface VisibleUnits {
  mode: PriceScaleMode;
  /** As drawn: `base` is what each is measured from. */
  drawn: SharedValue<SeriesConfig[]>;
}

/** What `seriesId` picks from in `LiveChartSeries`. */
export interface IndicatorSeriesList {
  /** In the units of the price axis, which can be percentages. */
  onAxis: SharedValue<SeriesConfig[]>;
  /** As the app passed them. */
  priced: SharedValue<SeriesConfig[]>;
  /** The axis' units when it measures from the left edge. `onAxis` then ends at the screen's. */
  visibleBase: PriceScaleMode | undefined;
  presentationTime: SharedValue<number | undefined> | undefined;
}

interface IndicatorChart {
  engine: ChartEngineLayout;
  palette: LiveChartPalette;
  font: SkFont;
  metrics: CandleMetrics;
  /** `null` in `LiveChart`, which has one source for all its indicators. */
  seriesList: IndicatorSeriesList | null;
  readouts: SharedValue<IndicatorReadouts>;
  panels: IndicatorPanelArea[];
  setPanel: SetIndicatorPanel;
  /** The chart's left and right padding, which panels share. */
  left: number;
  right: number;
  /** Which gutter holds the price labels. `null` without a price axis. */
  axisSide: "left" | "right" | null;
}

const IndicatorContext = createContext<IndicatorChart | null>(null);
export const IndicatorScaleContext = createContext<IndicatorScale | null>(null);
const IndicatorSourceContext = createContext<IndicatorSource | null>(null);

export function useIndicatorChart(): IndicatorChart {
  const chart = useContext(IndicatorContext);
  if (!chart) throw new Error("Indicators must be placed inside a LiveChart or LiveChartSeries.");
  return chart;
}

/** What indicators need of their chart. Mounted only when it has any. */
export function IndicatorLayer({
  padding,
  ranges,
  clip,
  children,
  ...chart
}: Omit<IndicatorChart, "left" | "right"> &
  Pick<IndicatorScale, "ranges" | "clip"> & { padding: ChartPadding; children: ReactNode }) {
  const { engine, palette, font, metrics, seriesList, readouts, panels, setPanel, axisSide } = chart;
  const { left, right } = padding;
  const value = useMemo(
    () => ({ engine, palette, font, metrics, seriesList, readouts, panels, setPanel, axisSide, left, right }),
    [engine, palette, font, metrics, seriesList, readouts, panels, setPanel, axisSide, left, right],
  );
  const plotPadding = useDerivedValue(() => padding, [padding]);
  const scale = useMemo(
    () => ({ panel: null, ranges, bounds: null, padding: plotPadding, clip }),
    [ranges, plotPadding, clip],
  );
  return (
    <IndicatorContext.Provider value={value}>
      <IndicatorScaleContext.Provider value={scale}>{children}</IndicatorScaleContext.Provider>
    </IndicatorContext.Provider>
  );
}

/** Hands `LiveChart`'s prices to its indicators. */
export function ChartPrices({
  points,
  candles,
  liveCandle,
  candleWidth,
  closedHours,
  children,
}: {
  points: SharedValue<LiveChartPoint[]>;
  candles: SharedValue<CandlePoint[]>;
  liveCandle: SharedValue<CandlePoint | null>;
  /** Seconds per candle. `null` in line mode. */
  candleWidth: number | null;
  closedHours: ClosedHours | null;
  children: ReactNode;
}) {
  // Not captured otherwise: they would calculate everything again without a reason.
  const line = candleWidth === null ? points : null;
  const finished = candleWidth === null ? null : candles;
  const forming = candleWidth === null ? null : liveCandle;
  const history = useDerivedValue(() => {
    const all = finished?.get();
    const lists = indicatorHistory(line?.get() ?? [], all ?? [], candleWidth, closedHours);
    return { ...lists, last: all?.[all.length - 1] };
  });
  // Finished candles change rarely and the forming one many times a second, so only that
  // one is replaced, in the same two lists.
  const listsRef = useRef<{ from?: object; all: IndicatorPrice[]; times: number[] }>({ all: [], times: [] });
  const prices = useDerivedValue<IndicatorPrices>(() => {
    const from = history.get();
    if (listsRef.current.from !== from) {
      listsRef.current = { from, all: from.all.slice(), times: from.times.slice() };
    }
    const { all, times } = listsRef.current;
    if (forming && candleWidth !== null) {
      setFormingPrice({ all, times }, from.all.length, from.last, forming.get(), candleWidth, closedHours);
    }
    return { all, times, history: from, candleWidth, series: null };
  });
  const source = useMemo(() => ({ prices, panel: null }), [prices]);
  return <IndicatorSourceContext.Provider value={source}>{children}</IndicatorSourceContext.Provider>;
}

/**
 * Hands one of `LiveChartSeries`' series to the indicators in `children`. Without an
 * id they keep the one around them. Does nothing in `LiveChart`.
 */
export function SeriesPrices({ seriesId, children }: { seriesId: string | undefined; children: ReactNode }) {
  const { seriesList } = useIndicatorChart();
  const { panel } = useContext(IndicatorScaleContext)!;
  const around = useContext(IndicatorSourceContext);
  if (!seriesList || (seriesId === undefined && around?.panel === panel)) return children;
  return (
    <PickedSeries {...seriesList} seriesId={seriesId} panel={panel}>
      {children}
    </PickedSeries>
  );
}

function PickedSeries({
  onAxis,
  priced,
  visibleBase,
  presentationTime,
  seriesId,
  panel,
  children,
}: IndicatorSeriesList & { seriesId: string | undefined; panel: string | null; children: ReactNode }) {
  const mode = panel === null ? visibleBase : undefined;
  const all = panel === null && !mode ? onAxis : priced;
  // The newest price a replay has reached. It moves price by price, so nothing is
  // calculated again on the frames in between.
  const lastTime = useDerivedValue(() => {
    const head = presentationTime?.get();
    if (head === undefined) return Infinity;
    const { data, candles, liveCandle } = indicatorSeries(all.get(), seriesId) ?? { data: [] };
    if (liveCandle && liveCandle.time <= head) return liveCandle.time;
    const samples = candles ?? data;
    let last = samples.length - 1;
    while (last >= 0 && samples[last].time > head) last--;
    return last < 0 ? -Infinity : samples[last].time;
  }, [all, seriesId, presentationTime]);
  const prices = useDerivedValue<IndicatorPrices>(() => {
    const item = indicatorSeries(all.get(), seriesId, lastTime.get());
    if (!item) return { all: [], times: [], history: {}, candleWidth: null, series: null };
    const { data, candles = [], liveCandle = null } = item;
    const candleWidth = item.candles ? seriesCandleWidth(item) : null;
    const series = { id: item.id, name: item.label ?? item.id };
    if (item.visible === false) return { all: [], times: [], history: {}, candleWidth, series };
    const lists = indicatorHistory(data, candles, candleWidth, null);
    if (candleWidth !== null) {
      setFormingPrice(lists, candles.length, candles[candles.length - 1], liveCandle, candleWidth, null);
    }
    return { ...lists, history: lists, candleWidth, series };
  }, [all, seriesId, lastTime]);
  const source = useMemo(
    () => ({ prices, panel, units: mode && { mode, drawn: onAxis } }),
    [prices, panel, mode, onAxis],
  );
  return <IndicatorSourceContext.Provider value={source}>{children}</IndicatorSourceContext.Provider>;
}

/** The prices around this indicator. */
export function useIndicatorSource(): IndicatorSource {
  return useContext(IndicatorSourceContext)!;
}

/** A formula, and whether it is one of ours: only those know about a memory. */
export interface IndicatorCalculation {
  compute: IndicatorFormula;
  isBuiltIn?: boolean;
}

/** What an indicator keeps between prices, so that a moving last price costs one step. */
interface IndicatorCache {
  by?: IndicatorFormula;
  /** What `values` were calculated from. */
  prices?: IndicatorPrices;
  length?: number;
  memory: IndicatorMemory;
  values: IndicatorValue[];
  /** The values as drawn, and how many of them come before the last price. */
  points?: IndicatorPoint[];
  settled: number;
}

/**
 * An indicator's values, ready to draw. Also reports them to the crosshair, and
 * their visible range to the scale they are drawn on.
 */
export function useIndicatorValues({
  compute,
  isBuiltIn,
  label,
  upColor,
  downColor,
  colorBy,
  includeInRange,
  fromZero,
}: IndicatorCalculation & {
  label: string;
  upColor: string;
  downColor: string;
  colorBy: "value" | "candle";
  includeInRange: boolean;
  /** Always keep zero in the range, for bars. */
  fromZero: boolean;
}) {
  const { engine, readouts } = useIndicatorChart();
  const { prices, units } = useIndicatorSource();
  const { panel, ranges } = useContext(IndicatorScaleContext)!;
  const { timestamp, displayWindow } = engine;
  const headTime = engine.tipTime ?? timestamp;

  const { mode, drawn } = units ?? {};
  // Not captured otherwise: they would run this on every frame.
  const edge = units && timestamp;
  const width = units && displayWindow;
  const cacheRef = useRef<IndicatorCache>({ memory: {}, values: [], settled: 0 });
  const points = useDerivedValue<{ all: IndicatorPoint[] }>(() => {
    const cache = cacheRef.current;
    const from = prices.get();
    const { all, times, series } = from;
    const count = all.length;
    const isSameHistory =
      cache.by === compute && cache.prices?.history === from.history && cache.length === count;
    // Scrolling moves the units, not the prices.
    if (!isSameHistory || cache.prices !== from) {
      if (!isSameHistory) cache.memory = {};
      // The lists are used again for the next price, so the app's own formula gets a copy.
      cache.values = isBuiltIn ? compute(all, cache.memory) : compute(all.slice());
      cache.by = compute;
      cache.prices = from;
      cache.length = count;
    }
    const { values } = cache;
    let base = NaN;
    let first = 0;
    let end = Infinity;
    if (mode && drawn && edge && width) {
      base = indicatorSeries(drawn.get(), series?.id)?.base ?? NaN;
      end = edge.get();
      const start = end - width.get();
      // The line enters from the last one before the left edge.
      let last = count;
      while (first < last) {
        const mid = (first + last) >> 1;
        if (times[mid] < start) first = mid + 1;
        else last = mid;
      }
      first = Math.max(0, first - 1);
    }
    let result: IndicatorPoint[] = [];
    if (isBuiltIn && isSameHistory && !mode && cache.points) {
      first = Math.max(0, count - 1);
      result = cache.points;
      result.length = cache.settled;
    }
    cache.points = mode ? undefined : result;
    for (let i = first; i < Math.min(values.length, count); i++) {
      if (times[i - 1] > end) break;
      if (i === count - 1) cache.settled = result.length;
      const price = values[i];
      if (price === null || !Number.isFinite(price)) continue;
      const value = mode ? toAxisUnits(price, base, mode) : price;
      const up = colorBy === "candle" ? all[i].value >= all[i].open : value >= 0;
      result.push(mode ? { time: times[i], value, up, price } : { time: times[i], value, up });
    }
    // The list itself is kept, and only another object tells the ones below.
    return { all: result };
  });

  const id = useId();
  useAnimatedReaction(
    () => ({ current: points.get().all, from: prices.get() }),
    ({ current, from: { candleWidth, series } }) => {
      readouts.set({
        ...readouts.get(),
        [id]: { label, colors: [upColor, downColor], panel, points: current, candleWidth, series },
      });
    },
    [points, prices, readouts, id, label, upColor, downColor, panel],
  );
  useAnimatedReaction(
    () => {
      if (!includeInRange) return "";
      const { all } = points.get();
      const halfCandle = (prices.get().candleWidth ?? 0) / 2;
      const start = timestamp.get() - displayWindow.get() - halfCandle;
      const end = headTime.get() + halfCandle;
      let min = Infinity;
      let max = -Infinity;
      for (let i = firstAfter(all, end) - 1; i >= 0 && all[i].time > start; i--) {
        const value = all[i].price ?? all[i].value;
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
      if (min > max) return "";
      // A string compares by content, so unchanged frames write nothing.
      return fromZero ? `${Math.min(min, 0)},${Math.max(max, 0)}` : `${min},${max}`;
    },
    (range) => {
      const all = ranges.get();
      // Against the entry itself: the previous range outlives a hidden `Activity`,
      // whose cleanup deletes the entry.
      if (all[id]?.join(",") === range) return;
      ranges.set({ ...all, [id]: range ? range.split(",").map(Number) : [] });
    },
    [points, includeInRange, fromZero, prices, timestamp, displayWindow, headTime, ranges, id],
  );
  useEffect(
    () => () => {
      ranges.modify((all) => {
        "worklet";
        delete all[id];
        return all;
      });
    },
    [ranges, id],
  );
  useEffect(
    () => () => {
      readouts.modify((all) => {
        "worklet";
        delete all[id];
        return all;
      });
    },
    [readouts, id],
  );
  return points;
}

/**
 * A line calculated from the chart's own prices. Place it inside `LiveChart` or
 * `LiveChartSeries`, or in an `IndicatorPanel` for a scale of its own. `compute` gets every price and
 * returns one value for each, or `null` where there is none yet. It runs on the UI
 * thread when a price changes, so it must be a worklet.
 */
export function Indicator({ compute, ...line }: IndicatorProps) {
  return <CalculatedLine {...line} compute={compute} />;
}

type LineProps = Omit<IndicatorProps, "compute"> & IndicatorCalculation;

/** An indicator's line, with one of our formulas or the app's. */
export function CalculatedLine({ seriesId, ...line }: LineProps) {
  return (
    <SeriesPrices seriesId={seriesId}>
      <IndicatorLine {...line} />
    </SeriesPrices>
  );
}

function IndicatorLine({
  label = "",
  color,
  strokeWidth = 1.5,
  opacity = 1,
  intervals,
  includeInRange = true,
  compute,
  isBuiltIn,
}: Omit<LineProps, "seriesId">) {
  const { engine, palette } = useIndicatorChart();
  const { bounds, padding, clip } = useContext(IndicatorScaleContext)!;
  const { timestamp, displayWindow, displayMin, displayMax, canvasWidth, canvasHeight, isLog } = engine;
  const headTime = engine.tipTime ?? timestamp;
  const lineColor = color ?? palette.line;
  const points = useIndicatorValues({
    compute, isBuiltIn, label, upColor: lineColor, downColor: lineColor, colorBy: "value", includeInRange, fromZero: false,
  });

  const builder = usePathBuilder();
  const path = useDerivedValue(() => {
    const line = builder.get();
    const { min, max } = bounds ? bounds.get() : { min: displayMin.get(), max: displayMax.get() };
    const screen = buildReferenceLineSeriesPoints(
      points.get().all,
      timestamp.get(),
      displayWindow.get(),
      min,
      max,
      canvasWidth.get(),
      canvasHeight.get(),
      padding.get(),
      false,
      true,
      undefined,
      headTime.get(),
      isLog && !bounds,
    );
    for (let i = 0; i < screen.length; i += 2) {
      if (i === 0) line.moveTo(screen[0], screen[1]);
      else line.lineTo(screen[i], screen[i + 1]);
    }
    return line.detach();
  });

  return (
    <Group opacity={opacity} clip={clip}>
      <Path
        path={path}
        style="stroke"
        strokeWidth={strokeWidth}
        strokeCap="round"
        strokeJoin="round"
        color={lineColor}
      >
        {intervals ? <DashPathEffect intervals={intervals} /> : null}
      </Path>
    </Group>
  );
}

/** Average of the last `period` prices or candle closes. */
export function MovingAverage({ period = 20, type = "simple", ...line }: MovingAverageProps) {
  const compute = useCallback(
    (prices: IndicatorPrice[], memory?: IndicatorMemory) => {
      "worklet";
      return type === "exponential"
        ? exponentialAverage(prices, period, memory)
        : simpleAverage(prices, period, memory);
    },
    [period, type],
  );
  const label = `${type === "exponential" ? "EMA" : "MA"} ${period}`;
  return <CalculatedLine label={label} {...line} compute={compute} isBuiltIn />;
}

function BollingerLine({
  period,
  deviations,
  ...line
}: Omit<IndicatorProps, "compute"> & { period: number; deviations: number }) {
  const compute = useCallback(
    (prices: IndicatorPrice[], memory?: IndicatorMemory) => {
      "worklet";
      return bollingerBand(prices, period, deviations, memory);
    },
    [period, deviations],
  );
  return <CalculatedLine {...line} compute={compute} isBuiltIn />;
}

/** A moving average with a line `deviations` standard deviations above and below. */
export function BollingerBands({ period = 20, deviations = 2, label = "BB", seriesId, ...line }: BollingerBandsProps) {
  const labelled = (name: string) => (label ? `${label} ${name}` : "");
  return (
    <SeriesPrices seriesId={seriesId}>
      <BollingerLine {...line} label={labelled("upper")} period={period} deviations={deviations} />
      <MovingAverage {...line} label={labelled("middle")} period={period} opacity={(line.opacity ?? 1) / 2} />
      <BollingerLine {...line} label={labelled("lower")} period={period} deviations={-deviations} />
    </SeriesPrices>
  );
}

/** Volume-weighted average price since midnight UTC. Needs candles with `volume`. */
export function Vwap(line: VwapProps) {
  return <CalculatedLine label="VWAP" {...line} compute={volumeWeightedAverage} isBuiltIn />;
}
