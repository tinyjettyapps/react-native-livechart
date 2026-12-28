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

/** What a new list of prices has in common with the one before it. */
export interface PriceChange {
  /** How many are new in front. */
  added: number;
  /** How many are gone from the front. */
  dropped: number;
  /** All before this place are the same, apart from those `added`. */
  same: number;
}

/** The prices an indicator reads, where they are drawn, and whose they are. */
export interface IndicatorPrices extends PriceChange {
  all: IndicatorPrice[];
  /** Where each is drawn: a candle's through the middle of its body. */
  times: number[];
  /** This version of the prices, and the one that the change is counted from. */
  version: object;
  before: object | null;
  /** Seconds per candle. `null` for a line. */
  candleWidth: number | null;
  /** `null` in `LiveChart`, and for an unknown `seriesId`. */
  series: { id: string; name: string } | null;
}

/** A formula's running numbers from before the price at a place. */
interface Checkpoint {
  at: number;
  state: number[];
}

/** What a formula keeps for the next time, so that it only goes through what has changed. */
export interface IndicatorMemory {
  values?: IndicatorValue[];
  checkpoints?: Checkpoint[];
  /** Values before this place are still right, once those in front are. */
  same?: number;
  /** Set when the first price is another one: where the prices it has seen begin. */
  front?: number;
  /** Answer: how many values in front it has changed. */
  changed?: number;
  /** The same for each formula that this one reads. */
  inputs?: Record<string, IndicatorMemory>;
}

/** A formula with a memory. It writes into `memory.values` and returns them. */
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

/** One point of a line, or one candle, as formulas read it. */
function toPrice(sample: LiveChartPoint | CandlePoint, closed: ClosedHours | null): IndicatorPrice {
  "worklet";
  const time = toRealTime(closed, sample.time);
  if ("close" in sample) {
    const { open, high, low, close, volume = 0 } = sample;
    return { time, value: close, open, high, low, volume };
  }
  const { value } = sample;
  return { time, value, open: value, high: value, low: value, volume: 0 };
}

function isSamePrice(sample: LiveChartPoint | CandlePoint, price: IndicatorPrice): boolean {
  "worklet";
  if (!("close" in sample)) return sample.value === price.value;
  return (
    sample.close === price.value &&
    sample.open === price.open &&
    sample.high === price.high &&
    sample.low === price.low &&
    (sample.volume ?? 0) === price.volume
  );
}

/** Lists of prices that are brought up to date in place. */
export interface PriceLists extends Pick<IndicatorPrices, "all" | "times"> {
  /** Where the forming candle is, or would be. */
  formingAt: number;
}

/**
 * Brings `lists` up to date and says what has changed, or `null` if nothing has. The chart
 * gets its prices whole, as other objects each time, so they are compared by content.
 */
export function updatePrices(
  lists: PriceLists,
  /** The points of a line, or finished candles. */
  samples: LiveChartPoint[] | CandlePoint[],
  /** Comes after the finished ones, or in place of the last when it is the same. */
  forming: CandlePoint | null,
  /** Seconds per candle. `null` for a line. */
  candleWidth: number | null,
  closed: ClosedHours | null,
  /** When only the forming candle can have changed. */
  isHistorySame = false,
): PriceChange | null {
  "worklet";
  const finished = samples.length;
  const formingAt = forming && samples[finished - 1]?.time === forming.time ? finished - 1 : finished;
  const count = forming ? formingAt + 1 : finished;
  const half = (candleWidth ?? 0) / 2;
  let { all, times } = lists;
  const seen = all.length;

  let added = 0;
  let dropped = 0;
  const first = count === 0 ? NaN : (finished > 0 && formingAt > 0 ? samples[0] : forming ?? samples[0]).time + half;
  if (!isHistorySame && seen > 0) {
    if (first < times[0]) {
      while (added < count && (added === formingAt && forming ? forming : samples[added]).time + half < times[0]) added++;
    } else {
      while (dropped < seen && times[dropped] < first) dropped++;
    }
  }
  if (dropped === seen || added === count) {
    added = 0;
    dropped = 0;
  }
  let same = isHistorySame ? Math.min(lists.formingAt, formingAt) : added;
  for (; same < count; same++) {
    const at = same - added + dropped;
    const sample = same === formingAt && forming ? forming : samples[same];
    if (at >= seen || times[at] !== sample.time + half || !isSamePrice(sample, all[at])) break;
  }
  // Nothing in common: all of it is new.
  if (same === added) {
    same = 0;
    added = 0;
    dropped = 0;
  }
  lists.formingAt = formingAt;
  if (same === count && added === 0 && dropped === 0 && seen === count) return null;

  if (added > 0 || dropped > 0) {
    const front = (samples as LiveChartPoint[]).slice(0, added);
    all = front.map((sample) => toPrice(sample, closed)).concat(all.slice(dropped));
    times = front.map(({ time }) => time + half).concat(times.slice(dropped));
    lists.all = all;
    lists.times = times;
  }
  all.length = same;
  times.length = same;
  for (let i = same; i < count; i++) {
    const sample = i === formingAt && forming ? forming : samples[i];
    all.push(toPrice(sample, closed));
    times.push(sample.time + half);
  }
  return { added, dropped, same };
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

/** Prices between two checkpoints. */
const CHECKPOINT_GAP = 128;
/** Running numbers this close (relative) give the same picture from there on. */
const STATE_TOLERANCE = 1e-10;

function isSameState(a: number[], b: number[]): boolean {
  "worklet";
  return a.every((x, i) => Math.abs(x - b[i]) <= STATE_TOLERANCE * Math.max(Math.abs(x), Math.abs(b[i])));
}

/** Keeps the running numbers from before the last price, and a few on the way. */
function addCheckpoint(checkpoints: Checkpoint[], at: number, isLast: boolean, state: number[]): void {
  "worklet";
  const count = checkpoints.length;
  const last = count > 0 ? checkpoints[count - 1].at : -CHECKPOINT_GAP;
  if (last === at || (!isLast && at - last < CHECKPOINT_GAP)) return;
  // The one before was only kept for being the last.
  if (count > 1 && at - checkpoints[count - 2].at < CHECKPOINT_GAP) checkpoints.pop();
  checkpoints.push({ at, state: state.slice() });
}

/**
 * Goes through the prices with `step`, which keeps its running numbers in `state`. With a
 * `memory` it carries on from the last checkpoint before a change. When the first price is
 * another one it starts again, and stops as soon as its numbers are those of a checkpoint:
 * what comes after that is known.
 */
function calculate(
  count: number,
  memory: IndicatorMemory | undefined,
  start: number[],
  step: (state: number[], i: number) => IndicatorValue,
): IndicatorValue[] {
  "worklet";
  const { same = 0, front, values = [], checkpoints: known = [] } = memory ?? {};
  while (known.length > 0 && known[known.length - 1].at > same) known.pop();
  const latest = known[known.length - 1];
  const last = count - 1;
  let isSettled = latest !== undefined && front === undefined;
  let checkpoints = isSettled ? known : [];
  let state = isSettled ? latest.state.slice() : start;
  let i = isSettled ? latest.at : 0;
  let changed = isSettled ? 0 : count;
  let next = 0;
  while (i < count) {
    // From one place with something to do to the next, as most prices need only their step.
    let stop = i === last ? count : last;
    if (memory) {
      addCheckpoint(checkpoints, i, i === last, state);
      if (i < last) stop = Math.min(last, checkpoints[checkpoints.length - 1].at + CHECKPOINT_GAP);
    }
    if (!isSettled) {
      while (next < known.length && known[next].at <= i) next++;
      if (next < known.length) stop = Math.min(stop, known[next].at);
    }
    // `null` or nothing while a formula warms up, which its running numbers don't say.
    const before = values[stop - 1];
    for (; i < stop; i++) values[i] = step(state, i);
    if (isSettled || known[next]?.at !== i || typeof before !== "number" || values[i - 1] === null) continue;
    if (!isSameState(state, known[next].state)) continue;
    isSettled = true;
    changed = i;
    checkpoints = checkpoints.concat(known.slice(next));
    state = latest.state.slice();
    i = latest.at;
  }
  values.length = count;
  if (memory) {
    memory.values = values;
    memory.checkpoints = checkpoints;
    memory.changed = changed;
  }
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
 * a count and a sum until then, and the average, from `at` on in `state`.
 */
function smooth(state: number[], at: number, value: number, period: number): IndicatorValue {
  "worklet";
  if (state[at] >= period) {
    state[at + 2] += (value - state[at + 2]) * (2 / (period + 1));
    return state[at + 2];
  }
  state[at]++;
  state[at + 1] += value;
  if (state[at] < period) return null;
  state[at + 2] = state[at + 1] / period;
  state[at + 1] = 0;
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

/** A formula, and whether we call it (built-in, or from `createIndicator`): only those know about a memory. */
export interface IndicatorCalculation {
  compute: IndicatorFormula;
  isBuiltIn?: boolean;
}

/** What an indicator keeps from one price to the next. */
export interface IndicatorCache {
  by?: IndicatorFormula;
  colorBy?: "value" | "candle";
  /** The prices that all below is from. */
  version?: object;
  memory: IndicatorMemory;
  values: IndicatorValue[];
  /** The values as drawn, in the units of the prices. */
  points: IndicatorPoint[];
}

function countDrawn(values: IndicatorValue[], from: number, to: number): number {
  "worklet";
  let count = 0;
  for (let i = from; i < to; i++) if (Number.isFinite(values[i])) count++;
  return count;
}

/** Gets a memory ready for the prices that come after those it has seen. */
function carryOver(memory: IndicatorMemory, { added, dropped, same }: PriceChange): void {
  "worklet";
  const isMoved = added > 0 || dropped > 0;
  memory.same = same;
  memory.front = isMoved ? added : undefined;
  if (!isMoved) return;
  const shift = added - dropped;
  memory.values = (new Array(added) as IndicatorValue[]).concat(memory.values!.slice(dropped));
  memory.checkpoints = (memory.checkpoints ?? [])
    .filter(({ at }) => at >= dropped)
    .map(({ at, state }) => ({ at: at + shift, state }));
}

/**
 * Brings an indicator's values and points up to date. Goes through the changed prices only,
 * unless the formula is the app's own, which gets a list that it can keep.
 */
export function updateIndicator(
  cache: IndicatorCache,
  prices: IndicatorPrices,
  { compute, isBuiltIn }: IndicatorCalculation,
  colorBy: "value" | "candle",
): void {
  "worklet";
  const { all, times, version, before, added, dropped } = prices;
  const isSameFormula = cache.by === compute && cache.colorBy === colorBy;
  if (isSameFormula && cache.version === version) return;
  const isNext = isBuiltIn && isSameFormula && before !== null && cache.version === before && prices.same > 0;
  const same = isNext ? prices.same : 0;
  const old = cache.values;
  // How many of the last points go, counted before the formula writes over their values.
  const gone = isNext ? countDrawn(old, same - added + dropped, old.length) : 0;
  const isMoved = isNext && (added > 0 || dropped > 0);
  if (!isNext) {
    cache.memory = {};
  } else {
    const { memory } = cache;
    carryOver(memory, prices);
    if (memory.inputs) for (const name in memory.inputs) carryOver(memory.inputs[name], prices);
  }
  const values = isBuiltIn ? compute(all, cache.memory) : compute(all.slice());
  cache.by = compute;
  cache.colorBy = colorBy;
  cache.version = version;
  cache.values = values;

  const count = Math.min(values.length, all.length);
  const addPoints = (points: IndicatorPoint[], from: number, to: number) => {
    for (let i = from; i < to; i++) {
      const value = values[i];
      if (value === null || !Number.isFinite(value)) continue;
      points.push({ time: times[i], value, up: colorBy === "candle" ? all[i].value >= all[i].open : value >= 0 });
    }
    return points;
  };
  const changed = isNext ? cache.memory.changed! : count;
  if (changed >= same) {
    cache.points = addPoints([], 0, count);
    return;
  }
  let { points } = cache;
  points.length -= gone;
  if (isMoved) {
    const seen = dropped + Math.max(0, changed - added);
    points = addPoints([], 0, changed).concat(points.slice(countDrawn(old, 0, seen)));
  }
  cache.points = addPoints(points, same, count);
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

/** For formulas that look back at `count` prices only: a value needs no others. */
function fromRecent(
  prices: IndicatorPrice[],
  count: number,
  memory: IndicatorMemory | undefined,
  formula: (prices: IndicatorPrice[]) => IndicatorValue[],
): IndicatorValue[] {
  "worklet";
  const { values, same = 0, front } = memory ?? {};
  if (!memory || !values || same === 0) {
    const all = formula(prices);
    if (memory) {
      memory.values = all;
      memory.changed = all.length;
    }
    return all;
  }
  const refresh = (from: number, to: number) => {
    const first = Math.max(0, from - count + 1);
    const some = formula(prices.slice(first, to));
    for (let i = from; i < to; i++) values[i] = some[i - first];
  };
  memory.changed = front === undefined ? 0 : Math.min(prices.length, front + count - 1);
  refresh(0, memory.changed);
  refresh(Math.max(same, memory.changed), prices.length);
  values.length = prices.length;
  return values;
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
