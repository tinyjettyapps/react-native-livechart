import { toRealTime, type ClosedHours } from "./closedHours";
import type { CandlePoint, IndicatorPrice, IndicatorValue, LiveChartPoint } from "../types";

const SECONDS_PER_DAY = 86_400;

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

/** Average that weighs recent prices more. Starts from the first simple average. */
export function exponentialAverage(prices: IndicatorPrice[], period: number): IndicatorValue[] {
  "worklet";
  const weight = 2 / (period + 1);
  let sum = 0;
  let average = 0;
  return prices.map(({ value }, i) => {
    if (i < period) {
      sum += value;
      average = sum / period;
      return i === period - 1 ? average : null;
    }
    average += (value - average) * weight;
    return average;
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
