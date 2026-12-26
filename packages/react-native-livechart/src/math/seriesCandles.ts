import { DEFAULT_CANDLE_WIDTH_SECONDS } from "../constants";
import type { CandlePoint, SeriesConfig } from "../types";

/** Seconds covered by each of a candle series' candles. */
export function seriesCandleWidth(series: Pick<SeriesConfig, "candleWidth">): number {
  "worklet";
  return series.candleWidth ?? DEFAULT_CANDLE_WIDTH_SECONDS;
}

/** The last candle that started at or before `time`. */
export function seriesCandleAt(series: SeriesConfig, time: number): CandlePoint | null {
  "worklet";
  const { candles = [], liveCandle } = series;
  if (liveCandle && liveCandle.time <= time) return liveCandle;
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].time <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 ? candles[lo - 1] : null;
}

/**
 * Give every candle series its closes as `data`, stamped with the candle's start.
 * Everything that isn't drawing or fitting candles then reads one kind of series.
 * Returns `series` itself when none has candles.
 */
export function withCandleCloses(series: SeriesConfig[]): SeriesConfig[] {
  "worklet";
  let result = series;
  for (let i = 0; i < series.length; i++) {
    const { candles, liveCandle } = series[i];
    if (!candles) continue;
    if (result === series) result = series.slice();
    const data = candles.map(({ time, close }) => ({ time, value: close }));
    if (liveCandle) {
      if (candles[candles.length - 1]?.time === liveCandle.time) data.pop();
      data.push({ time: liveCandle.time, value: liveCandle.close });
    }
    result[i] = { ...series[i], data };
  }
  return result;
}
