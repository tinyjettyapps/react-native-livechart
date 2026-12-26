import type { CandlePoint, PriceScaleMode, SeriesConfig } from "../types";
import { isUsableBase, toAxisUnits } from "./priceScale";

/** Samples kept from before the left edge: the line enters from one, momentum reads 20. */
const LEAD_IN = 20;

/** One series measured from the left edge, and what it was calculated from. */
export interface VisibleRebase {
  revision: object | undefined;
  source: Pick<SeriesConfig, "data" | "candles" | "liveCandle">;
  base: number;
  /** Bounds in `candles`, or in `data` for a line. */
  first: number;
  last: number;
  series: SeriesConfig;
}

/** Index of the first sample at or after `time`, or only after it. */
function indexAt(samples: { time: number }[], time: number, isAfter: boolean): number {
  "worklet";
  let lo = 0;
  let hi = samples.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].time < time || (isAfter && samples[mid].time === time)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The price a series is measured from when `time` is the left edge: on its line, or
 * between the opens of its candles, so it moves smoothly while samples leave the screen.
 * A series that starts later is measured from its start, one that ended from its end.
 * Skips prices that can't be a reference. NaN when there is no other.
 */
export function basePriceAt(series: SeriesConfig, time: number): number {
  "worklet";
  const { data, candles, liveCandle } = series;
  const samples: { time: number }[] = candles ?? data;
  const priceOf = (i: number) => (candles ? candles[i].open : data[i].value);
  const next = indexAt(samples, time, false);
  const isLive = next === samples.length && candles && liveCandle != null;
  if (isLive && (next === 0 || liveCandle.time <= time)) return liveCandle.open;

  const right = isLive ? liveCandle.open : next < samples.length ? priceOf(next) : NaN;
  const left = next > 0 ? priceOf(next - 1) : NaN;
  // Near zero between a gain and a loss, every other price would be endlessly far away.
  if (left * right > 0) {
    const start = samples[next - 1].time;
    const end = isLive ? liveCandle.time : samples[next].time;
    return left + ((right - left) * (time - start)) / (end - start);
  }
  for (let i = next; i < samples.length; i++) if (isUsableBase(priceOf(i))) return priceOf(i);
  for (let i = next - 1; i >= 0; i--) if (isUsableBase(priceOf(i))) return priceOf(i);
  return NaN;
}

export function rebaseCandle(candle: CandlePoint, base: number, mode: PriceScaleMode): CandlePoint {
  "worklet";
  return {
    ...candle,
    open: toAxisUnits(candle.open, base, mode),
    high: toAxisUnits(candle.high, base, mode),
    low: toAxisUnits(candle.low, base, mode),
    close: toAxisUnits(candle.close, base, mode),
  };
}

/** `convert` the samples from `first` to `last`, and the oldest, which bounds scrolling. */
function convertPart<T>(samples: T[], first: number, last: number, convert: (sample: T) => T): T[] {
  "worklet";
  const result: T[] = [];
  if (samples.length > 0) result.push(convert(samples[0]));
  for (let i = Math.max(1, first); i < last; i++) result.push(convert(samples[i]));
  return result;
}

/**
 * `series` measured from its price at the left edge, which it returns as `base`. Only
 * holds what is on screen between `start` and `end`. Reuses `previous` while neither the
 * prices nor the base changed; without a revision an edit in place would go unnoticed.
 */
export function rebaseVisible(
  series: SeriesConfig,
  start: number,
  end: number,
  mode: PriceScaleMode,
  revision: object | undefined,
  previous: VisibleRebase | undefined,
): VisibleRebase {
  "worklet";
  const { data, candles, liveCandle } = series;
  const samples: { time: number }[] = candles ?? data;
  const base = basePriceAt(series, start);
  const first = Math.max(0, indexAt(samples, start, false) - LEAD_IN);
  const last = end === Infinity ? samples.length : indexAt(samples, end, true);
  const isSame = previous !== undefined && revision !== undefined && previous.revision === revision &&
    previous.source.data === data && previous.source.candles === candles && previous.source.liveCandle === liveCandle &&
    Object.is(previous.base, base) && previous.first === first && previous.last === last;
  const part = isSame ? previous.series : {
    // A forming candle's close is in `data` too, past the last of `candles`.
    data: convertPart(data, first, last === samples.length ? data.length : last, (point) => ({ ...point, value: toAxisUnits(point.value, base, mode) })),
    candles: candles && convertPart(candles, first, last, (candle) => rebaseCandle(candle, base, mode)),
    liveCandle: liveCandle && rebaseCandle(liveCandle, base, mode),
  };
  return {
    revision,
    source: { data, candles, liveCandle },
    base,
    first,
    last,
    series: {
      ...series,
      data: part.data,
      candles: part.candles,
      liveCandle: part.liveCandle,
      value: toAxisUnits(series.value, base, mode),
      base,
    },
  };
}
