import { toRealTime, type ClosedHours } from "./closedHours";
import type {
  CandlePoint,
  IndicatorPrice,
  IndicatorValue,
  LiveChartPoint,
  ScrubIndicator,
  SeriesConfig,
} from "../types";
import { interpolateAtTime } from "./interpolate";

const SECONDS_PER_DAY = 86_400;

/** An indicator's value where it is drawn. `up` picks a bar's color. */
export interface IndicatorPoint extends LiveChartPoint {
  up: boolean;
  /** `value` before it was converted to the units of an axis that measures from its left edge. */
  price?: number;
}

/** Where an indicator's prices are drawn, and whose they are. */
export interface IndicatorSlots {
  /** One for each price. */
  times: number[];
  /** Seconds per candle. `null` for a line. */
  candleWidth: number | null;
  /** `null` in `LiveChart`, and for an unknown `seriesId`. */
  series: { id: string; name: string } | null;
}

/** What one indicator has to say at any time, for the crosshair and the legends. */
export interface IndicatorReadout extends Pick<IndicatorSlots, "candleWidth" | "series"> {
  label: string;
  /** Text colors of its `up` and other values. */
  colors: [string, string];
  /** The panel it is in, or `null` on the price plot. */
  panel: string | null;
  points: IndicatorPoint[];
}

export type IndicatorReadouts = Record<string, IndicatorReadout>;

/** A value the crosshair points at. */
export interface IndicatorReading extends ScrubIndicator {
  color: string;
  panel: string | null;
  seriesId?: string;
}

/** The chart's prices as indicators read them: the points, or the candles with the forming one. */
export function indicatorPrices(
  points: LiveChartPoint[],
  candles: CandlePoint[] | null,
  liveCandle: CandlePoint | null,
  closed: ClosedHours | null,
): IndicatorPrice[] {
  "worklet";
  if (!candles) {
    return points.map(({ time, value }) => ({
      time: toRealTime(closed, time), value, open: value, high: value, low: value, volume: 0,
    }));
  }
  const last = candles[candles.length - 1];
  const finished = liveCandle && last?.time === liveCandle.time ? candles.slice(0, -1) : candles;
  const all = liveCandle ? finished.concat(liveCandle) : finished;
  return all.map(({ time, open, high, low, close, volume = 0 }) => ({
    time: toRealTime(closed, time), value: close, open, high, low, volume,
  }));
}

/** Where each of {@link indicatorPrices} is drawn: a candle's through the middle of its body. */
export function indicatorTimes(
  points: LiveChartPoint[],
  candles: CandlePoint[],
  liveCandle: CandlePoint | null,
  candleWidth: number | null,
): number[] {
  "worklet";
  if (candleWidth === null) return points.map(({ time }) => time);
  const starts = candles.map(({ time }) => time);
  if (liveCandle && starts[starts.length - 1] !== liveCandle.time) starts.push(liveCandle.time);
  return starts.map((time) => time + candleWidth / 2);
}

/**
 * The series an indicator reads: the one with `id`, or the first. With a replay's
 * `lastTime`, without the prices after it. Undefined when unknown.
 */
export function indicatorSeries(
  all: SeriesConfig[],
  id: string | undefined,
  lastTime = Infinity,
): SeriesConfig | undefined {
  "worklet";
  const item = id === undefined ? all[0] : all.find((other) => other.id === id);
  if (!item || lastTime === Infinity) return item;
  const { data, candles, liveCandle } = item;
  return {
    ...item,
    data: data.filter(({ time }) => time <= lastTime),
    candles: candles?.filter(({ time }) => time <= lastTime),
    liveCandle: liveCandle && liveCandle.time <= lastTime ? liveCandle : null,
  };
}

/** Average of the last `period` prices. */
export function simpleAverage(prices: IndicatorPrice[], period: number): IndicatorValue[] {
  "worklet";
  let sum = 0;
  return prices.map(({ value }, i) => {
    sum += value;
    if (i >= period) sum -= prices[i - period].value;
    return i >= period - 1 ? sum / period : null;
  });
}

/** Exponential average of any values, starting from the first simple average. */
function smooth(values: IndicatorValue[], period: number): IndicatorValue[] {
  "worklet";
  const weight = 2 / (period + 1);
  let count = 0;
  let sum = 0;
  let average = 0;
  return values.map((value) => {
    if (value === null) return null;
    count++;
    if (count <= period) {
      sum += value;
      average = sum / period;
      return count === period ? average : null;
    }
    average += (value - average) * weight;
    return average;
  });
}

/** Average that weighs recent prices more. Starts from the first simple average. */
export function exponentialAverage(prices: IndicatorPrice[], period: number): IndicatorValue[] {
  "worklet";
  return smooth(prices.map(({ value }) => value), period);
}

/** Relative strength index with Wilder's smoothing, from 0 to 100. */
export function relativeStrength(prices: IndicatorPrice[], period: number): IndicatorValue[] {
  "worklet";
  let gain = 0;
  let loss = 0;
  return prices.map(({ value }, i) => {
    if (i === 0) return null;
    const change = value - prices[i - 1].value;
    // A plain average of the first `period` changes, then a running one.
    const kept = i <= period ? 1 : (period - 1) / period;
    gain = gain * kept + Math.max(change, 0) / period;
    loss = loss * kept + Math.max(-change, 0) / period;
    if (i < period) return null;
    return gain + loss === 0 ? 50 : (100 * gain) / (gain + loss);
  });
}

/** Fast exponential average minus the slow one. */
export function macdLine(prices: IndicatorPrice[], fast: number, slow: number): IndicatorValue[] {
  "worklet";
  const slowAverage = exponentialAverage(prices, slow);
  return exponentialAverage(prices, fast).map((value, i) => {
    const other = slowAverage[i];
    return value === null || other === null ? null : value - other;
  });
}

/** Exponential average of the MACD line. */
export function macdSignal(
  prices: IndicatorPrice[],
  fast: number,
  slow: number,
  period: number,
): IndicatorValue[] {
  "worklet";
  return smooth(macdLine(prices, fast, slow), period);
}

/** The MACD line minus its signal. */
export function macdHistogram(
  prices: IndicatorPrice[],
  fast: number,
  slow: number,
  period: number,
): IndicatorValue[] {
  "worklet";
  const line = macdLine(prices, fast, slow);
  return smooth(line, period).map((signal, i) => {
    const value = line[i];
    return signal === null || value === null ? null : value - signal;
  });
}

/** The simple average moved by `deviations` standard deviations. */
export function bollingerBand(
  prices: IndicatorPrice[],
  period: number,
  deviations: number,
): IndicatorValue[] {
  "worklet";
  return simpleAverage(prices, period).map((mean, i) => {
    if (mean === null) return null;
    let squares = 0;
    for (let j = i - period + 1; j <= i; j++) squares += (prices[j].value - mean) ** 2;
    return mean + deviations * Math.sqrt(squares / period);
  });
}

/** Average price paid since midnight UTC, weighted by volume. */
export function volumeWeightedAverage(prices: IndicatorPrice[]): IndicatorValue[] {
  "worklet";
  let day = NaN;
  let paid = 0;
  let traded = 0;
  return prices.map(({ time, value, high, low, volume }) => {
    const today = Math.floor(time / SECONDS_PER_DAY);
    if (today !== day) {
      day = today;
      paid = 0;
      traded = 0;
    }
    paid += ((high + low + value) / 3) * volume;
    traded += volume;
    return traded > 0 ? paid / traded : null;
  });
}

/**
 * The value at a time on the chart's axis: the candle's own in candle mode, or a
 * point on the drawn line. `null` before the first value and for candles without one.
 */
export function indicatorPointAt(
  points: IndicatorPoint[],
  time: number,
  /** `null` in line mode. */
  candleWidth: number | null,
): IndicatorPoint | null {
  "worklet";
  let first = 0;
  let last = points.length;
  while (first < last) {
    const mid = (first + last) >> 1;
    if (points[mid].time <= time) first = mid + 1;
    else last = mid;
  }
  if (candleWidth === null) {
    const value = first > 0 ? interpolateAtTime(points, time) : null;
    return value === null ? null : { time, value, up: points[first - 1].up };
  }
  // Values sit at the middle of their candle, so it's one of the two around `time`.
  for (let i = Math.max(0, first - 1); i <= first && i < points.length; i++) {
    const offset = time - points[i].time;
    if (offset >= -candleWidth / 2 && offset < candleWidth / 2) return points[i];
  }
  return null;
}

/** The label, after its series' name where another series has the same one. */
export function indicatorName(
  { label, series }: Pick<IndicatorReadout, "label" | "series">,
  all: Pick<IndicatorReadout, "label" | "series">[],
): string {
  "worklet";
  const isShared = series && all.some((other) => other.label === label && other.series?.id !== series.id);
  return isShared ? `${series.name} ${label}` : label;
}

/** Every labelled value at a time, in the order the indicators were added. */
export function indicatorReadings(readouts: IndicatorReadouts, time: number): IndicatorReading[] {
  "worklet";
  const all = Object.values(readouts);
  const readings: IndicatorReading[] = [];
  for (const readout of all) {
    const { colors, panel, points, candleWidth, series } = readout;
    const point = readout.label ? indicatorPointAt(points, time, candleWidth) : null;
    if (!point) continue;
    readings.push({
      label: indicatorName(readout, all), value: point.value, color: colors[point.up ? 0 : 1], panel, seriesId: series?.id,
    });
  }
  return readings;
}

/** The labelled values at a time, as `onScrub` reports them. */
export function indicatorValues(readouts: IndicatorReadouts, time: number): { label: string; value: number }[] {
  "worklet";
  return indicatorReadings(readouts, time).map(({ label, value }) => ({ label, value }));
}

/** Short text for a panel's value, such as `56.21`, `1.24K` or `-0.0031`. */
export function formatIndicatorValue(value: number): string {
  "worklet";
  const size = Math.abs(value);
  if (size >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (size >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (size >= 1e3) return `${(value / 1e3).toFixed(2)}K`;
  if (size >= 0.1 || size === 0) return value.toFixed(2);
  return Number(value.toPrecision(2)).toString();
}

/** Average of the last `period` values, once there are that many. */
function windowAverage(values: IndicatorValue[], period: number): IndicatorValue[] {
  "worklet";
  return values.map((_, i) => {
    // Added up afresh: a running sum keeps rounding errors, which show as `2.4e-15` instead of 0.
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const value = values[j] ?? null;
      if (value === null) return null;
      sum += value;
    }
    return sum / period;
  });
}

/** Highest of the last `period` values at each one, in a single pass. */
function windowHighest(values: number[], period: number): number[] {
  "worklet";
  // Places of the values that can still become the highest, falling from `first` on.
  const candidates: number[] = [];
  let first = 0;
  return values.map((value, i) => {
    while (candidates.length > first && values[candidates[candidates.length - 1]] <= value) candidates.pop();
    candidates.push(i);
    if (candidates[first] <= i - period) first++;
    return values[candidates[first]];
  });
}

/**
 * %K: where the price is between the low (0) and the high (100) of the last `period`
 * prices, averaged over `smoothing`. 50 when they are the same, as for `relativeStrength`.
 */
export function stochasticK(prices: IndicatorPrice[], period: number, smoothing: number): IndicatorValue[] {
  "worklet";
  const highs = windowHighest(prices.map(({ high }) => high), period);
  const lows = windowHighest(prices.map(({ low }) => -low), period);
  const places = prices.map(({ value }, i) => {
    if (i < period - 1) return null;
    const lowest = -lows[i];
    return highs[i] === lowest ? 50 : (100 * (value - lowest)) / (highs[i] - lowest);
  });
  return windowAverage(places, smoothing);
}

/** %D: the average of the last `period` %K values. */
export function stochasticD(
  prices: IndicatorPrice[],
  kPeriod: number,
  smoothing: number,
  period: number,
): IndicatorValue[] {
  "worklet";
  return windowAverage(stochasticK(prices, kPeriod, smoothing), period);
}

/** Average distance a price covers, gaps from the last close included, with Wilder's smoothing. */
export function averageTrueRange(prices: IndicatorPrice[], period: number): IndicatorValue[] {
  "worklet";
  let average = 0;
  return prices.map(({ high, low }, i) => {
    // The first price has no close before it, so its range is all there is.
    const before = i > 0 ? prices[i - 1].value : high;
    const range = Math.max(high, before) - Math.min(low, before);
    // A plain average of the first `period` ranges, then a running one.
    const kept = i < period ? 1 : (period - 1) / period;
    average = average * kept + range / period;
    return i < period - 1 ? null : average;
  });
}
