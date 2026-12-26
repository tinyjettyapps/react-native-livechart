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

/** The prices an indicator reads, where they are drawn, and whose they are. */
export interface IndicatorPrices {
  all: IndicatorPrice[];
  /** Where each is drawn: a candle's through the middle of its body. */
  times: number[];
  /** The same object for as long as only the last price changes. */
  history: object;
  /** Seconds per candle. `null` for a line. */
  candleWidth: number | null;
  /** `null` in `LiveChart`, and for an unknown `seriesId`. */
  series: { id: string; name: string } | null;
}

/** What a formula keeps for the next time, when only the last price has changed. */
export interface IndicatorMemory {
  /** Its running numbers from before the last price. */
  state?: number[];
  values?: IndicatorValue[];
}

/** A built-in formula. It writes into `memory.values` and returns them. */
export type IndicatorFormula = (prices: IndicatorPrice[], memory?: IndicatorMemory) => IndicatorValue[];

/** What one indicator has to say at any time, for the crosshair and the legends. */
export interface IndicatorReadout extends Pick<IndicatorPrices, "candleWidth" | "series"> {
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

/** One candle as formulas read it. */
function candlePrice({ time, open, high, low, close, volume = 0 }: CandlePoint, closed: ClosedHours | null): IndicatorPrice {
  "worklet";
  return { time: toRealTime(closed, time), value: close, open, high, low, volume };
}

/** The points of a line, or finished candles, as formulas read them. */
export function indicatorHistory(
  points: LiveChartPoint[],
  candles: CandlePoint[],
  /** Seconds per candle. `null` for a line. */
  candleWidth: number | null,
  closed: ClosedHours | null,
): Pick<IndicatorPrices, "all" | "times"> {
  "worklet";
  if (candleWidth === null) {
    return {
      all: points.map(({ time, value }) => ({
        time: toRealTime(closed, time), value, open: value, high: value, low: value, volume: 0,
      })),
      times: points.map(({ time }) => time),
    };
  }
  return {
    all: candles.map((candle) => candlePrice(candle, closed)),
    times: candles.map(({ time }) => time + candleWidth / 2),
  };
}

/** Puts the forming candle after `count` finished ones, or in place of the last when it is the same. */
export function setFormingPrice(
  { all, times }: Pick<IndicatorPrices, "all" | "times">,
  count: number,
  lastFinished: CandlePoint | undefined,
  forming: CandlePoint | null,
  candleWidth: number,
  closed: ClosedHours | null,
): void {
  "worklet";
  all.length = count;
  times.length = count;
  if (lastFinished) all[count - 1] = candlePrice(lastFinished, closed);
  if (!forming) return;
  const at = lastFinished?.time === forming.time ? count - 1 : count;
  all[at] = candlePrice(forming, closed);
  times[at] = forming.time + candleWidth / 2;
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

/**
 * Goes through the prices with `step`, which keeps its running numbers in `state`. With a
 * `memory` of these prices it takes only the last step again, so both give the same values.
 */
function calculate(
  count: number,
  memory: IndicatorMemory | undefined,
  start: number[],
  step: (state: number[], i: number) => IndicatorValue,
): IndicatorValue[] {
  "worklet";
  const last = count - 1;
  const kept = memory?.state;
  const values = kept ? memory.values! : [];
  const state = kept ? kept.slice() : start;
  for (let i = kept ? last : 0; i <= last; i++) {
    if (memory && !kept && i === last) memory.state = state.slice();
    values[i] = step(state, i);
  }
  if (memory) memory.values = values;
  return values;
}

/** Average of the last `period` prices. */
export function simpleAverage(prices: IndicatorPrice[], period: number, memory?: IndicatorMemory): IndicatorValue[] {
  "worklet";
  return calculate(prices.length, memory, [0], (state, i) => {
    state[0] += prices[i].value;
    if (i >= period) state[0] -= prices[i - period].value;
    return i >= period - 1 ? state[0] / period : null;
  });
}

/**
 * One step of an exponential average that starts from the first simple average. It keeps
 * a count, a sum and the average from `at` on in `state`.
 */
function smooth(state: number[], at: number, value: number, period: number): IndicatorValue {
  "worklet";
  state[at]++;
  if (state[at] <= period) {
    state[at + 1] += value;
    state[at + 2] = state[at + 1] / period;
    return state[at] === period ? state[at + 2] : null;
  }
  state[at + 2] += (value - state[at + 2]) * (2 / (period + 1));
  return state[at + 2];
}

/** Average that weighs recent prices more. Starts from the first simple average. */
export function exponentialAverage(prices: IndicatorPrice[], period: number, memory?: IndicatorMemory): IndicatorValue[] {
  "worklet";
  return calculate(prices.length, memory, [0, 0, 0], (state, i) => smooth(state, 0, prices[i].value, period));
}

/** Relative strength index with Wilder's smoothing, from 0 to 100. */
export function relativeStrength(prices: IndicatorPrice[], period: number, memory?: IndicatorMemory): IndicatorValue[] {
  "worklet";
  return calculate(prices.length, memory, [0, 0], (state, i) => {
    if (i === 0) return null;
    const change = prices[i].value - prices[i - 1].value;
    // A plain average of the first `period` changes, then a running one.
    const kept = i <= period ? 1 : (period - 1) / period;
    const gain = (state[0] = state[0] * kept + Math.max(change, 0) / period);
    const loss = (state[1] = state[1] * kept + Math.max(-change, 0) / period);
    if (i < period) return null;
    return gain + loss === 0 ? 50 : (100 * gain) / (gain + loss);
  });
}

/** One step of the fast exponential average minus the slow one. Uses the first 6 of `state`. */
function macdStep(state: number[], value: number, fast: number, slow: number): IndicatorValue {
  "worklet";
  const quick = smooth(state, 0, value, fast);
  const calm = smooth(state, 3, value, slow);
  return quick === null || calm === null ? null : quick - calm;
}

/** Fast exponential average minus the slow one. */
export function macdLine(prices: IndicatorPrice[], fast: number, slow: number, memory?: IndicatorMemory): IndicatorValue[] {
  "worklet";
  return calculate(prices.length, memory, [0, 0, 0, 0, 0, 0], (state, i) => macdStep(state, prices[i].value, fast, slow));
}

/** Exponential average of the MACD line. */
export function macdSignal(
  prices: IndicatorPrice[],
  fast: number,
  slow: number,
  period: number,
  memory?: IndicatorMemory,
): IndicatorValue[] {
  "worklet";
  return calculate(prices.length, memory, [0, 0, 0, 0, 0, 0, 0, 0, 0], (state, i) => {
    const line = macdStep(state, prices[i].value, fast, slow);
    return line === null ? null : smooth(state, 6, line, period);
  });
}

/** The MACD line minus its signal. */
export function macdHistogram(
  prices: IndicatorPrice[],
  fast: number,
  slow: number,
  period: number,
  memory?: IndicatorMemory,
): IndicatorValue[] {
  "worklet";
  return calculate(prices.length, memory, [0, 0, 0, 0, 0, 0, 0, 0, 0], (state, i) => {
    const line = macdStep(state, prices[i].value, fast, slow);
    const signal = line === null ? null : smooth(state, 6, line, period);
    return line === null || signal === null ? null : line - signal;
  });
}

/** The simple average moved by `deviations` standard deviations. */
export function bollingerBand(
  prices: IndicatorPrice[],
  period: number,
  deviations: number,
  memory?: IndicatorMemory,
): IndicatorValue[] {
  "worklet";
  return calculate(prices.length, memory, [0], (state, i) => {
    state[0] += prices[i].value;
    if (i >= period) state[0] -= prices[i - period].value;
    if (i < period - 1) return null;
    const mean = state[0] / period;
    let squares = 0;
    for (let j = i - period + 1; j <= i; j++) squares += (prices[j].value - mean) ** 2;
    return mean + deviations * Math.sqrt(squares / period);
  });
}

/** Average price paid since midnight UTC, weighted by volume. */
export function volumeWeightedAverage(prices: IndicatorPrice[], memory?: IndicatorMemory): IndicatorValue[] {
  "worklet";
  // The day, what was paid on it and how much was traded.
  return calculate(prices.length, memory, [NaN, 0, 0], (state, i) => {
    const { time, value, high, low, volume } = prices[i];
    const today = Math.floor(time / SECONDS_PER_DAY);
    if (today !== state[0]) {
      state[0] = today;
      state[1] = 0;
      state[2] = 0;
    }
    state[1] += ((high + low + value) / 3) * volume;
    state[2] += volume;
    return state[2] > 0 ? state[1] / state[2] : null;
  });
}

/** Traded volume, for bars. */
export function tradedVolume(prices: IndicatorPrice[], memory?: IndicatorMemory): IndicatorValue[] {
  "worklet";
  return calculate(prices.length, memory, [], (_, i) => prices[i].volume);
}

/** Index of the first point after a time. */
export function firstAfter(points: LiveChartPoint[], time: number): number {
  "worklet";
  let first = 0;
  let last = points.length;
  while (first < last) {
    const mid = (first + last) >> 1;
    if (points[mid].time <= time) first = mid + 1;
    else last = mid;
  }
  return first;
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
  const first = firstAfter(points, time);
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

/** Where the price is in the range of the last `period` prices, averaged over `smoothing`. */
function placeInRange(prices: IndicatorPrice[], period: number, smoothing: number): IndicatorValue[] {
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

/** For formulas that look back at `count` prices only: the last value needs no others. */
function fromRecent(
  prices: IndicatorPrice[],
  count: number,
  memory: IndicatorMemory | undefined,
  formula: (prices: IndicatorPrice[]) => IndicatorValue[],
): IndicatorValue[] {
  "worklet";
  const values = memory?.values;
  if (values) values[prices.length - 1] = formula(prices.slice(-count)).pop()!;
  const all = values ?? formula(prices);
  if (memory) memory.values = all;
  return all;
}

/**
 * %K: where the price is between the low (0) and the high (100) of the last `period`
 * prices, averaged over `smoothing`. 50 when they are the same, as for `relativeStrength`.
 */
export function stochasticK(
  prices: IndicatorPrice[],
  period: number,
  smoothing: number,
  memory?: IndicatorMemory,
): IndicatorValue[] {
  "worklet";
  return fromRecent(prices, period + smoothing - 1, memory, (some) => placeInRange(some, period, smoothing));
}

/** %D: the average of the last `period` %K values. */
export function stochasticD(
  prices: IndicatorPrice[],
  kPeriod: number,
  smoothing: number,
  period: number,
  memory?: IndicatorMemory,
): IndicatorValue[] {
  "worklet";
  return fromRecent(prices, kPeriod + smoothing + period - 2, memory, (some) =>
    windowAverage(placeInRange(some, kPeriod, smoothing), period),
  );
}

/** Average distance a price covers, gaps from the last close included, with Wilder's smoothing. */
export function averageTrueRange(prices: IndicatorPrice[], period: number, memory?: IndicatorMemory): IndicatorValue[] {
  "worklet";
  return calculate(prices.length, memory, [0], (state, i) => {
    const { high, low } = prices[i];
    // The first price has no close before it, so its range is all there is.
    const before = i > 0 ? prices[i - 1].value : high;
    const range = Math.max(high, before) - Math.min(low, before);
    // A plain average of the first `period` ranges, then a running one.
    const kept = i < period ? 1 : (period - 1) / period;
    state[0] = state[0] * kept + range / period;
    return i < period - 1 ? null : state[0];
  });
}
