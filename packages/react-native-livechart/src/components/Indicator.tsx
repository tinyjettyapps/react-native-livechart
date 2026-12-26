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
  indicatorPrices,
  indicatorSeries,
  indicatorTimes,
  simpleAverage,
  volumeWeightedAverage,
  type IndicatorPoint,
  type IndicatorReadouts,
  type IndicatorSlots,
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
  prices: SharedValue<IndicatorPrice[]>;
  slots: SharedValue<IndicatorSlots>;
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
  const isCandle = candleWidth !== null;
  const prices = useDerivedValue(() =>
    indicatorPrices(
      points.get(),
      isCandle ? candles.get() : null,
      isCandle ? liveCandle.get() : null,
      closedHours,
    ),
  );
  const slots = useDerivedValue<IndicatorSlots>(() => ({
    times: indicatorTimes(points.get(), candles.get(), liveCandle.get(), candleWidth),
    candleWidth,
    series: null,
  }));
  const source = useMemo(() => ({ prices, slots, panel: null }), [prices, slots]);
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
  const prices = useDerivedValue(() => {
    const item = indicatorSeries(all.get(), seriesId, lastTime.get());
    if (!item || item.visible === false) return [];
    return indicatorPrices(item.data, item.candles ?? null, item.liveCandle ?? null, null);
  }, [all, seriesId, lastTime]);
  const slots = useDerivedValue<IndicatorSlots>(() => {
    const item = indicatorSeries(all.get(), seriesId, lastTime.get());
    if (!item) return { times: [], candleWidth: null, series: null };
    const candleWidth = item.candles ? seriesCandleWidth(item) : null;
    return {
      times: indicatorTimes(item.data, item.candles ?? [], item.liveCandle ?? null, candleWidth),
      candleWidth,
      series: { id: item.id, name: item.label ?? item.id },
    };
  }, [all, seriesId, lastTime]);
  const source = useMemo(
    () => ({ prices, slots, panel, units: mode && { mode, drawn: onAxis } }),
    [prices, slots, panel, mode, onAxis],
  );
  return <IndicatorSourceContext.Provider value={source}>{children}</IndicatorSourceContext.Provider>;
}

/** The prices around this indicator. */
export function useIndicatorSource(): IndicatorSource {
  return useContext(IndicatorSourceContext)!;
}

/**
 * An indicator's values, ready to draw. Also reports them to the crosshair, and
 * their visible range to the scale they are drawn on.
 */
export function useIndicatorValues({
  compute,
  label,
  upColor,
  downColor,
  colorBy,
  includeInRange,
  fromZero,
}: Pick<IndicatorProps, "compute"> & {
  label: string;
  upColor: string;
  downColor: string;
  colorBy: "value" | "candle";
  includeInRange: boolean;
  /** Always keep zero in the range, for bars. */
  fromZero: boolean;
}) {
  const { engine, readouts } = useIndicatorChart();
  const { prices, slots, units } = useIndicatorSource();
  const { panel, ranges } = useContext(IndicatorScaleContext)!;
  const { timestamp, displayWindow } = engine;
  const headTime = engine.tipTime ?? timestamp;

  const { mode, drawn } = units ?? {};
  // Not captured otherwise: they would run this on every frame.
  const edge = units && timestamp;
  const width = units && displayWindow;
  // Scrolling moves the units, not the prices.
  const calculated = useRef<{ from?: IndicatorPrice[]; by?: typeof compute; values: IndicatorValue[] }>({ values: [] });
  const points = useDerivedValue<IndicatorPoint[]>(() => {
    const all = prices.get();
    const { times: at, series } = slots.get();
    let values: IndicatorValue[];
    let base = NaN;
    let start = -Infinity;
    let end = Infinity;
    if (mode && drawn && edge && width) {
      const last = calculated.current;
      if (last.from !== all || last.by !== compute) calculated.current = { from: all, by: compute, values: compute(all) };
      values = calculated.current.values;
      base = indicatorSeries(drawn.get(), series?.id)?.base ?? NaN;
      end = edge.get();
      start = end - width.get();
    } else {
      values = compute(all);
    }
    const result: IndicatorPoint[] = [];
    for (let i = 0; i < Math.min(values.length, at.length); i++) {
      // The line enters from the last one before the left edge.
      if (at[i + 1] < start) continue;
      if (at[i - 1] > end) break;
      const price = values[i];
      if (price === null || !Number.isFinite(price)) continue;
      const value = mode ? toAxisUnits(price, base, mode) : price;
      const up = colorBy === "candle" ? all[i].value >= all[i].open : value >= 0;
      result.push(mode ? { time: at[i], value, up, price } : { time: at[i], value, up });
    }
    return result;
  });

  const id = useId();
  useAnimatedReaction(
    () => ({ current: points.get(), slot: slots.get() }),
    ({ current, slot: { candleWidth, series } }) => {
      readouts.set({
        ...readouts.get(),
        [id]: { label, colors: [upColor, downColor], panel, points: current, candleWidth, series },
      });
    },
    [points, slots, readouts, id, label, upColor, downColor, panel],
  );
  useAnimatedReaction(
    () => {
      if (!includeInRange) return "";
      const all = points.get();
      const halfCandle = (slots.get().candleWidth ?? 0) / 2;
      const start = timestamp.get() - displayWindow.get() - halfCandle;
      const end = headTime.get() + halfCandle;
      let min = Infinity;
      let max = -Infinity;
      for (let i = all.length - 1; i >= 0 && all[i].time > start; i--) {
        if (all[i].time > end) continue;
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
    [points, includeInRange, fromZero, slots, timestamp, displayWindow, headTime, ranges, id],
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
export function Indicator({ seriesId, ...line }: IndicatorProps) {
  return (
    <SeriesPrices seriesId={seriesId}>
      <IndicatorLine {...line} />
    </SeriesPrices>
  );
}

function IndicatorLine({
  compute,
  label = "",
  color,
  strokeWidth = 1.5,
  opacity = 1,
  intervals,
  includeInRange = true,
}: Omit<IndicatorProps, "seriesId">) {
  const { engine, palette } = useIndicatorChart();
  const { bounds, padding, clip } = useContext(IndicatorScaleContext)!;
  const { timestamp, displayWindow, displayMin, displayMax, canvasWidth, canvasHeight, isLog } = engine;
  const headTime = engine.tipTime ?? timestamp;
  const lineColor = color ?? palette.line;
  const points = useIndicatorValues({
    compute, label, upColor: lineColor, downColor: lineColor, colorBy: "value", includeInRange, fromZero: false,
  });

  const builder = usePathBuilder();
  const path = useDerivedValue(() => {
    const line = builder.get();
    const { min, max } = bounds ? bounds.get() : { min: displayMin.get(), max: displayMax.get() };
    const screen = buildReferenceLineSeriesPoints(
      points.get(),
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
    (prices: IndicatorPrice[]) => {
      "worklet";
      return type === "exponential" ? exponentialAverage(prices, period) : simpleAverage(prices, period);
    },
    [period, type],
  );
  const label = `${type === "exponential" ? "EMA" : "MA"} ${period}`;
  return <Indicator label={label} {...line} compute={compute} />;
}

function BollingerLine({
  period,
  deviations,
  ...line
}: Omit<IndicatorProps, "compute"> & { period: number; deviations: number }) {
  const compute = useCallback(
    (prices: IndicatorPrice[]) => {
      "worklet";
      return bollingerBand(prices, period, deviations);
    },
    [period, deviations],
  );
  return <Indicator {...line} compute={compute} />;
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
  return <Indicator label="VWAP" {...line} compute={volumeWeightedAverage} />;
}
