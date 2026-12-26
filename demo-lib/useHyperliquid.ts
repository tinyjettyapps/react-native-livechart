import { useEffect, useState } from "react";
import { AppState } from "react-native";
import type { CandlePoint, LiveChartPoint } from "react-native-livechart";
import { useSharedValue } from "react-native-reanimated";

import {
  appendNewer,
  INTERVAL_SECONDS,
  openHyperliquidFeed,
  upsertCandle,
  type DayStats,
  type FeedStatus,
  type Interval,
} from "./hyperliquid";

const MAX_TICKS = 4000;

/** Live Hyperliquid prices as the shared values `LiveChart` reads. */
export function useHyperliquid(coin: string, interval: Interval) {
  /** Every trade, continuing from the closes of the finished candles. */
  const ticks = useSharedValue<LiveChartPoint[]>([]);
  const candles = useSharedValue<CandlePoint[]>([]);
  const liveCandle = useSharedValue<CandlePoint | null>(null);
  const value = useSharedValue(0);
  const stats = useSharedValue<DayStats | null>(null);
  const [status, setStatus] = useState<FeedStatus>("connecting");
  const [loadedKey, setLoadedKey] = useState("");
  const key = `${coin}:${interval}`;

  useEffect(() => {
    // This feed's own copies. Reading them back from the UI thread would block.
    let points: LiveChartPoint[] = [];
    let bars: CandlePoint[] = [];

    const showPoints = (next: LiveChartPoint[]) => {
      if (next.length === 0) return;
      points = appendNewer(points, next).slice(-MAX_TICKS);
      ticks.set(points);
      value.set(points[points.length - 1].value);
    };
    const open = () =>
      openHyperliquidFeed(coin, interval, {
        onStatus: setStatus,
        onHistory: (history) => {
          bars = history;
          const finished = bars.slice(0, -1);
          const forming = bars[bars.length - 1] ?? null;
          candles.set(finished);
          liveCandle.set(forming);
          showPoints(
            finished.map(({ time, close }) => ({ time: time + INTERVAL_SECONDS[interval], value: close })),
          );
          if (forming) value.set(forming.close);
          setLoadedKey(key);
        },
        onCandle: (candle) => {
          const forming = bars[bars.length - 1];
          bars = upsertCandle(bars, candle);
          // Most updates only move the forming candle.
          if (candle.time !== forming?.time) candles.set(bars.slice(0, -1));
          liveCandle.set(bars[bars.length - 1]);
        },
        onTrades: showPoints,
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
      ticks.set([]);
      candles.set([]);
      liveCandle.set(null);
      value.set(0);
      stats.set(null);
    };
  }, [coin, interval, key, ticks, candles, liveCandle, value, stats]);

  return { ticks, candles, liveCandle, value, stats, status, isLoaded: loadedKey === key };
}
