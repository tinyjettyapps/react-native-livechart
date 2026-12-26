import { DashPathEffect, Group, Path, type SkFont } from "@shopify/react-native-skia";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, type ReactNode } from "react";
import { useAnimatedReaction, useDerivedValue, type SharedValue } from "react-native-reanimated";
import type { ChartEngineLayout } from "../core/useLiveChartEngine";
import type { ChartPadding } from "../draw/line";
import { usePathBuilder } from "../hooks/usePathBuilder";
import type { ClosedHours } from "../math/closedHours";
import {
  bollingerBand,
  exponentialAverage,
  indicatorPrices,
  simpleAverage,
  volumeWeightedAverage,
  type IndicatorPoint,
  type IndicatorReadouts,
} from "../math/indicators";
import type { IndicatorPanelArea, SetIndicatorPanel } from "../hooks/useIndicatorPanels";
import { buildReferenceLineSeriesPoints } from "../math/referenceLineSeries";
import type {
  BollingerBandsProps,
  CandleMetrics,
  CandlePoint,
  IndicatorPrice,
  IndicatorProps,
  LiveChartPalette,
  LiveChartPoint,
  MovingAverageProps,
  VwapProps,
} from "../types";

/** Lowest and highest visible value of each indicator, by its id. */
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

interface IndicatorChart {
  engine: ChartEngineLayout;
  palette: LiveChartPalette;
  font: SkFont;
  metrics: CandleMetrics;
  /** Seconds per candle. `null` in line mode. */
  candleWidth: number | null;
  /** In the chart's own order; `times[i]` is where `prices[i]` is drawn. */
  prices: SharedValue<IndicatorPrice[]>;
  times: SharedValue<number[]>;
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

export function useIndicatorChart(): IndicatorChart {
  const chart = useContext(IndicatorContext);
  if (!chart) throw new Error("Indicators must be placed inside a LiveChart.");
  return chart;
}

/** Hands the chart's prices to its children. Mounted only when it has any. */
export function IndicatorLayer({
  padding,
  points,
  candles,
  liveCandle,
  closedHours,
  ranges,
  clip,
  children,
  ...chart
}: Omit<IndicatorChart, "prices" | "times" | "left" | "right"> &
  Pick<IndicatorScale, "ranges" | "clip"> & {
    padding: ChartPadding;
    points: SharedValue<LiveChartPoint[]>;
    candles: SharedValue<CandlePoint[]>;
    liveCandle: SharedValue<CandlePoint | null>;
    closedHours: ClosedHours | null;
    children: ReactNode;
  }) {
  const { engine, palette, font, metrics, candleWidth, readouts, panels, setPanel, axisSide } = chart;
  const isCandle = candleWidth !== null;
  const prices = useDerivedValue(() =>
    indicatorPrices(
      points.get(),
      isCandle ? candles.get() : null,
      isCandle ? liveCandle.get() : null,
      closedHours,
    ),
  );
  const times = useDerivedValue(() => {
    if (candleWidth === null) return points.get().map(({ time }) => time);
    const starts = candles.get().map(({ time }) => time);
    const live = liveCandle.get();
    if (live && starts[starts.length - 1] !== live.time) starts.push(live.time);
    // Through the middle of the bodies.
    return starts.map((time) => time + candleWidth / 2);
  });
  const { left, right } = padding;
  const value = useMemo(
    () => ({
      engine, palette, font, metrics, candleWidth, readouts, panels, setPanel, axisSide, prices, times, left, right,
    }),
    [engine, palette, font, metrics, candleWidth, readouts, panels, setPanel, axisSide, prices, times, left, right],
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
  const { engine, prices, times, readouts, candleWidth } = useIndicatorChart();
  const { panel, ranges } = useContext(IndicatorScaleContext)!;
  const { timestamp, displayWindow } = engine;
  const headTime = engine.tipTime ?? timestamp;

  const points = useDerivedValue<IndicatorPoint[]>(() => {
    const all = prices.get();
    const values = compute(all);
    const at = times.get();
    const result: IndicatorPoint[] = [];
    for (let i = 0; i < Math.min(values.length, at.length); i++) {
      const value = values[i];
      if (value === null || !Number.isFinite(value)) continue;
      const up = colorBy === "candle" ? all[i].value >= all[i].open : value >= 0;
      result.push({ time: at[i], value, up });
    }
    return result;
  });

  const id = useId();
  useAnimatedReaction(
    () => points.get(),
    (current) => {
      readouts.set({
        ...readouts.get(),
        [id]: { label, colors: [upColor, downColor], panel, points: current },
      });
    },
    [points, readouts, id, label, upColor, downColor, panel],
  );
  const halfCandle = (candleWidth ?? 0) / 2;
  useAnimatedReaction(
    () => {
      if (!includeInRange) return "";
      const all = points.get();
      const start = timestamp.get() - displayWindow.get() - halfCandle;
      const end = headTime.get() + halfCandle;
      let min = Infinity;
      let max = -Infinity;
      for (let i = all.length - 1; i >= 0 && all[i].time > start; i--) {
        if (all[i].time > end) continue;
        min = Math.min(min, all[i].value);
        max = Math.max(max, all[i].value);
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
    [points, includeInRange, fromZero, halfCandle, timestamp, displayWindow, headTime, ranges, id],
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
 * A line calculated from the chart's own prices. Place it inside `LiveChart`, or in
 * an `IndicatorPanel` for a scale of its own. `compute` gets every price and
 * returns one value for each, or `null` where there is none yet. It runs on the UI
 * thread when a price changes, so it must be a worklet.
 */
export function Indicator({
  compute,
  label = "",
  color,
  strokeWidth = 1.5,
  opacity = 1,
  intervals,
  includeInRange = true,
}: IndicatorProps) {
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
export function BollingerBands({ period = 20, deviations = 2, label = "BB", ...line }: BollingerBandsProps) {
  const labelled = (name: string) => (label ? `${label} ${name}` : "");
  return (
    <>
      <BollingerLine {...line} label={labelled("upper")} period={period} deviations={deviations} />
      <MovingAverage {...line} label={labelled("middle")} period={period} opacity={(line.opacity ?? 1) / 2} />
      <BollingerLine {...line} label={labelled("lower")} period={period} deviations={-deviations} />
    </>
  );
}

/** Volume-weighted average price since midnight UTC. Needs candles with `volume`. */
export function Vwap(line: VwapProps) {
  return <Indicator label="VWAP" {...line} compute={volumeWeightedAverage} />;
}
