import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import type { CandlePoint, LiveChartPoint, VisibleRange } from "react-native-livechart";
import { useSharedValue, type SharedValue } from "react-native-reanimated";

import {
  createHistoryPager,
  INTERVAL_SECONDS,
  newerPoints,
  openHyperliquidFeed,
  type DayStats,
  type FeedStatus,
  type HistoryState,
  type Interval,
} from "./hyperliquid";

/** Older trades give way to the closes of their candles, so a day of them doesn't pile up. */
const KEEP_TRADES_SECONDS = 15 * 60;

/** Only the new items cross to the UI thread, not the whole list again. */
function append<T>(list: SharedValue<T[]>, items: T[]) {
  list.modify((all) => {
    "worklet";
    for (const item of items) (all as T[]).push(item);
    return all;
  });
}

function prepend<T>(list: SharedValue<T[]>, items: T[]) {
  list.modify((all) => {
    "worklet";
    return items.concat(all) as typeof all;
  });
}

/** Swap in the item with the same time. It is one of the last, if it is there. */
function correct<T extends { time: number }>(list: SharedValue<T[]>, item: T) {
  list.modify((all) => {
    "worklet";
    let i = all.length - 1;
    while (i >= 0 && all[i].time > item.time) i--;
    if (all[i]?.time === item.time) (all as T[])[i] = item;
    return all;
  });
}

/** The closes up to a time, then the trades after it. */
function joinTrades(ticks: SharedValue<LiveChartPoint[]>, closes: SharedValue<LiveChartPoint[]>, from: number) {
  ticks.modify((all) => {
    "worklet";
    const before = closes.get();
    let end = before.length;
    while (end > 0 && before[end - 1].time > from) end--;
    let start = all.length;
    while (start > 0 && all[start - 1].time > from) start--;
    return before.slice(0, end).concat(all.slice(start)) as typeof all;
  });
}

/** Live Hyperliquid prices as the shared values `LiveChart` reads. */
export function useHyperliquid(coin: string, interval: Interval) {
  /** Finished candles. */
  const candles = useSharedValue<CandlePoint[]>([]);
  const liveCandle = useSharedValue<CandlePoint | null>(null);
  /** The price at the end of each finished candle. */
  const closes = useSharedValue<LiveChartPoint[]>([]);
  /** The closes, and then every trade. */
  const ticks = useSharedValue<LiveChartPoint[]>([]);
  const value = useSharedValue(0);
  const stats = useSharedValue<DayStats | null>(null);
  const [status, setStatus] = useState<FeedStatus>("connecting");
  const [historyState, setHistoryState] = useState<HistoryState>("idle");
  const [loadedKey, setLoadedKey] = useState("");
  const key = `${coin}:${interval}`;
  const pagerRef = useRef<ReturnType<typeof createHistoryPager> | null>(null);

  useEffect(() => {
    const seconds = INTERVAL_SECONDS[interval];
    // What this thread needs to know of the lists. Reading them back would block.
    let oldest: number | null = null;
    let forming: CandlePoint | null = null;
    let lastTick = -Infinity;

    const closeOf = ({ time, close }: CandlePoint) => ({ time: time + seconds, value: close });
    const addTicks = (points: LiveChartPoint[]) => {
      const newer = newerPoints(lastTick, points);
      if (newer.length === 0) return;
      const last = newer[newer.length - 1];
      lastTick = last.time;
      append(ticks, newer);
      value.set(last.value);
    };
    const finish = (finished: CandlePoint[]) => {
      if (finished.length === 0) return;
      append(candles, finished);
      append(closes, finished.map(closeOf));
      joinTrades(ticks, closes, Date.now() / 1000 - KEEP_TRADES_SECONDS);
    };

    const pager = createHistoryPager(coin, interval, {
      getOldest: () => oldest,
      onPage: (page) => {
        oldest = page[0].time;
        prepend(candles, page);
        prepend(closes, page.map(closeOf));
        joinTrades(ticks, closes, Date.now() / 1000 - KEEP_TRADES_SECONDS);
      },
      onState: setHistoryState,
    });
    pagerRef.current = pager;

    const open = () =>
      openHyperliquidFeed(coin, interval, {
        onStatus: setStatus,
        getNewest: () => forming?.time ?? null,
        onHistory: (history) => {
          const latest = history[history.length - 1];
          if (latest) {
            const continues = forming !== null && history[0].time <= forming.time;
            const from = continues ? forming!.time : -Infinity;
            const finished = history.slice(0, -1).filter(({ time }) => time >= from);
            forming = latest;
            if (continues) {
              finish(finished);
            } else {
              oldest = history[0].time;
              candles.set(finished);
              closes.set(finished.map(closeOf));
              ticks.set([]);
              lastTick = -Infinity;
            }
            addTicks(finished.map(closeOf));
            liveCandle.set(latest);
            value.set(latest.close);
            if (!continues) pager.restart();
          }
          setLoadedKey(key);
        },
        onCandle: (candle) => {
          if (forming && candle.time < forming.time) {
            correct(candles, candle);
            correct(closes, closeOf(candle));
            return;
          }
          if (forming && candle.time > forming.time) finish([forming]);
          oldest ??= candle.time;
          forming = candle;
          liveCandle.set(candle);
        },
        onTrades: addTicks,
        onStats: (next) => stats.set(next),
      });

    // Phones cut the connection of a backgrounded app, so close it and catch up.
    let close: (() => void) | null = AppState.currentState === "background" ? null : open();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        close?.();
        close = null;
      } else if (state === "active") {
        close ??= open();
      }
    });
    return () => {
      subscription.remove();
      close?.();
      pager.stop();
      setHistoryState("idle");
      candles.set([]);
      closes.set([]);
      ticks.set([]);
      liveCandle.set(null);
      value.set(0);
      stats.set(null);
    };
  }, [coin, interval, key, ticks, closes, candles, liveCandle, value, stats]);

  /** For `onVisibleRangeChange`: loads older candles when the chart gets near the oldest. */
  const handleVisibleRange = useCallback((range: VisibleRange) => pagerRef.current?.setRange(range), []);

  return {
    candles, liveCandle, closes, ticks, value, stats, status, historyState, handleVisibleRange,
    isLoaded: loadedKey === key,
  };
}
