import type { CandlePoint } from "../types";
import { updatePrices, type PriceLists } from "./indicators";

/** The finished candles as Heikin Ashi draws them, kept so that a change costs only what is new. */
export interface HeikinAshiHistory {
  /** The real candles they were made from. */
  lists: PriceLists;
  drawn: CandlePoint[];
}

/**
 * A Heikin Ashi candle opens in the middle of the body `before` it, or of its own when that
 * one has no prices. Otherwise one bad candle would hide all that follow.
 */
export function heikinAshiCandle(candle: CandlePoint, before: CandlePoint | undefined): CandlePoint {
  "worklet";
  const { open: realOpen, high, low, close: realClose } = candle;
  const middle = before ? (before.open + before.close) / 2 : NaN;
  const open = Number.isNaN(middle) ? (realOpen + realClose) / 2 : middle;
  const close = (realOpen + high + low + realClose) / 4;
  return { ...candle, open, close, high: Math.max(high, open, close), low: Math.min(low, open, close) };
}

/** The forming candle, which can have the time of the last finished one. */
export function formingHeikinAshi(candle: CandlePoint | null, drawn: CandlePoint[]): CandlePoint | null {
  "worklet";
  if (!candle) return null;
  let before = drawn.length - 1;
  while (before >= 0 && drawn[before].time >= candle.time) before--;
  return heikinAshiCandle(candle, drawn[before]);
}

/**
 * The finished candles, another list when one has changed. An older page moves the opens
 * after it, but by half as much with every candle: once that no longer shows, the rest is
 * kept. Candles dropped in front change nothing, or the oldest ones would move while the
 * chart streams.
 */
export function updateHeikinAshi(history: HeikinAshiHistory, candles: CandlePoint[]): CandlePoint[] {
  "worklet";
  const change = updatePrices(history.lists, candles, null, null, null);
  if (!change) return history.drawn;
  const { added, dropped, same } = change;
  const known = history.drawn;
  let drawn = added > 0 ? [] : known.slice(dropped, dropped + same);
  for (let i = drawn.length; i < candles.length; i++) {
    const next = heikinAshiCandle(candles[i], drawn[i - 1]);
    if (i >= added && i < same) {
      const { open } = known[i - added];
      if (Math.abs(next.open - open) <= 1e-12 * Math.abs(open)) {
        drawn = drawn.concat(known.slice(i - added, same - added));
        i = same - 1;
        continue;
      }
    }
    drawn.push(next);
  }
  history.drawn = drawn;
  return drawn;
}
