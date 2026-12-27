import { useEffect, useRef } from "react";
import { useAnimatedReaction, useDerivedValue, type SharedValue } from "react-native-reanimated";
import type { IndicatorRanges } from "../components/Indicator";
import { historyRange, makeHistoryRangeCache } from "../core/historyRangeCache";
import type { ChartEngineLayout, ChartEngineScroll } from "../core/useLiveChartEngine";
import { formingHeikinAshi, updateHeikinAshi, type HeikinAshiHistory } from "../math/heikinAshi";
import type { CandlePoint } from "../types";

const RANGE_ID = "heikinAshi";

/**
 * The chart's candles as Heikin Ashi draws them. Only the drawing reads these: everything
 * that says a price keeps the real candles. Their opens can lie outside the real highs and
 * lows, so the price range makes room for them as it does for an indicator.
 */
export function useHeikinAshi(
  engine: ChartEngineLayout & Pick<ChartEngineScroll, "viewEnd">,
  candles: SharedValue<CandlePoint[]>,
  liveCandle: SharedValue<CandlePoint | null>,
  ranges: SharedValue<IndicatorRanges>,
) {
  const { timestamp, displayWindow, viewEnd } = engine;
  const history = useRef<HeikinAshiHistory>({ lists: { all: [], times: [], formingAt: 0 }, drawn: [] });
  // Finished candles change rarely and the forming one many times a second.
  const drawn = useDerivedValue(() => updateHeikinAshi(history.current, candles.get()));
  const drawnLive = useDerivedValue(() => formingHeikinAshi(liveCandle.get(), drawn.get()));

  const rangeCache = useRef(makeHistoryRangeCache());
  useAnimatedReaction(
    () => {
      const end = timestamp.get();
      const all = drawn.get();
      const live = drawnLive.get();
      const visible = historyRange(all, true, end - displayWindow.get(), end, all, rangeCache.current);
      // As in the engine: while the chart follows, it is in view even when its clock is ahead.
      const isLiveVisible = live !== null && (viewEnd.get() === null || live.time <= end);
      const min = isLiveVisible ? Math.min(visible.min, live.low) : visible.min;
      const max = isLiveVisible ? Math.max(visible.max, live.high) : visible.max;
      // A string compares by content, so unchanged frames write nothing.
      return min > max ? "" : `${min},${max}`;
    },
    (range) => {
      const all = ranges.get();
      if (all[RANGE_ID]?.join(",") === range) return;
      ranges.set({ ...all, [RANGE_ID]: range ? range.split(",").map(Number) : [] });
    },
    [drawn, drawnLive, timestamp, displayWindow, viewEnd, ranges],
  );
  useEffect(
    () => () => {
      ranges.modify((all) => {
        "worklet";
        delete all[RANGE_ID];
        return all;
      });
    },
    [ranges],
  );
  return { candles: drawn, liveCandle: drawnLive };
}
