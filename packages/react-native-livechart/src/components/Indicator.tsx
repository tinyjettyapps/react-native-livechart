import { DashPathEffect, Group, Path } from "@shopify/react-native-skia";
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
} from "../math/indicators";
import { buildReferenceLineSeriesPoints } from "../math/referenceLineSeries";
import type {
  BollingerBandsProps,
  CandlePoint,
  IndicatorPrice,
  IndicatorProps,
  LiveChartPoint,
  MovingAverageProps,
  VwapProps,
} from "../types";

/** Lowest and highest visible value of each indicator, by its id. */
export type IndicatorRanges = Record<string, number[]>;

interface IndicatorChart {
  engine: ChartEngineLayout;
  padding: ChartPadding;
  /** In the chart's own order; `times[i]` is where `prices[i]` is drawn. */
  prices: SharedValue<IndicatorPrice[]>;
  times: SharedValue<number[]>;
  ranges: SharedValue<IndicatorRanges>;
  defaultColor: string;
}

const IndicatorContext = createContext<IndicatorChart | null>(null);

/** Hands the chart's prices to its children. Mounted only when it has any. */
export function IndicatorLayer({
  engine,
  padding,
  points,
  candles,
  liveCandle,
  candleWidth,
  closedHours,
  ranges,
  defaultColor,
  children,
}: Pick<IndicatorChart, "engine" | "padding" | "ranges" | "defaultColor"> & {
  points: SharedValue<LiveChartPoint[]>;
  /** `null` in line mode. */
  candles: SharedValue<CandlePoint[]> | null;
  liveCandle: SharedValue<CandlePoint | null>;
  candleWidth: number;
  closedHours: ClosedHours | null;
  children: ReactNode;
}) {
  const prices = useDerivedValue(() =>
    indicatorPrices(points.get(), candles ? candles.get() : null, candles ? liveCandle.get() : null, closedHours),
  );
  const times = useDerivedValue(() => {
    if (!candles) return points.get().map(({ time }) => time);
    const starts = candles.get().map(({ time }) => time);
    const live = liveCandle.get();
    if (live && starts[starts.length - 1] !== live.time) starts.push(live.time);
    // Through the middle of the bodies.
    return starts.map((time) => time + candleWidth / 2);
  });
  const chart = useMemo(
    () => ({ engine, padding, prices, times, ranges, defaultColor }),
    [engine, padding, prices, times, ranges, defaultColor],
  );
  return <IndicatorContext.Provider value={chart}>{children}</IndicatorContext.Provider>;
}

/**
 * A line calculated from the chart's own prices. Place it inside `LiveChart`:
 * `compute` gets every price and returns one value for each, or `null` where there
 * is none yet. It runs on the UI thread when a price changes, so it must be a
 * worklet.
 */
export function Indicator({
  compute,
  color,
  strokeWidth = 1.5,
  opacity = 1,
  intervals,
  includeInRange = true,
}: IndicatorProps) {
  const chart = useContext(IndicatorContext);
  if (!chart) throw new Error("Indicators must be placed inside a LiveChart.");
  const { engine, padding, prices, times, ranges, defaultColor } = chart;
  const { timestamp, displayWindow, displayMin, displayMax, canvasWidth, canvasHeight, isLog } = engine;
  const headTime = engine.tipTime ?? timestamp;

  const points = useDerivedValue<LiveChartPoint[]>(() => {
    const values = compute(prices.get());
    const at = times.get();
    const result: LiveChartPoint[] = [];
    for (let i = 0; i < Math.min(values.length, at.length); i++) {
      const value = values[i];
      if (value !== null && Number.isFinite(value)) result.push({ time: at[i], value });
    }
    return result;
  });

  const id = useId();
  useAnimatedReaction(
    () => {
      if (!includeInRange) return "";
      const all = points.get();
      const start = timestamp.get() - displayWindow.get();
      const end = headTime.get();
      let min = Infinity;
      let max = -Infinity;
      for (let i = all.length - 1; i >= 0 && all[i].time >= start; i--) {
        if (all[i].time > end) continue;
        min = Math.min(min, all[i].value);
        max = Math.max(max, all[i].value);
      }
      // A string compares by content, so unchanged frames write nothing.
      return min <= max ? `${min},${max}` : "";
    },
    (range, previous) => {
      if (range === previous) return;
      ranges.set({ ...ranges.get(), [id]: range ? range.split(",").map(Number) : [] });
    },
    [points, includeInRange, timestamp, displayWindow, headTime, ranges, id],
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

  const builder = usePathBuilder();
  const path = useDerivedValue(() => {
    const line = builder.get();
    const screen = buildReferenceLineSeriesPoints(
      points.get(),
      timestamp.get(),
      displayWindow.get(),
      displayMin.get(),
      displayMax.get(),
      canvasWidth.get(),
      canvasHeight.get(),
      padding,
      false,
      true,
      undefined,
      headTime.get(),
      isLog,
    );
    for (let i = 0; i < screen.length; i += 2) {
      if (i === 0) line.moveTo(screen[0], screen[1]);
      else line.lineTo(screen[i], screen[i + 1]);
    }
    return line.detach();
  });

  return (
    <Group opacity={opacity}>
      <Path
        path={path}
        style="stroke"
        strokeWidth={strokeWidth}
        strokeCap="round"
        strokeJoin="round"
        color={color ?? defaultColor}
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
  return <Indicator {...line} compute={compute} />;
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
export function BollingerBands({ period = 20, deviations = 2, ...line }: BollingerBandsProps) {
  return (
    <>
      <BollingerLine {...line} period={period} deviations={deviations} />
      <MovingAverage {...line} period={period} opacity={(line.opacity ?? 1) / 2} />
      <BollingerLine {...line} period={period} deviations={-deviations} />
    </>
  );
}

/** Volume-weighted average price since midnight UTC. Needs candles with `volume`. */
export function Vwap(line: VwapProps) {
  return <Indicator {...line} compute={volumeWeightedAverage} />;
}
