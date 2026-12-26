import { useEffect, useRef, useState } from "react";
import { useSharedValue, type SharedValue } from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";

import { crossLines, type CrossLine, type PriceCrossState } from "../math/priceCross";
import { fromAxisUnits, toAxisUnits } from "../math/priceScale";
import { referenceLineForm } from "../math/referenceLines";
import { basePriceAt } from "../math/visibleBase";
import type { PriceCrossEvent, PriceScaleMode, ReferenceLine, SeriesConfig } from "../types";
import { useLatestCallback } from "./useLatestCallback";
import { ownBasePrice } from "./useRebasedSeries";

// Apart from the price-range (-1,000,000…) and view-end (-2,000,000…) listener IDs.
let nextPriceListenerId = -3_000_000;

/** The lines with `onCross` for the UI thread, and the way back to their callbacks. */
function useCrossCallbacks(lines: ReferenceLine[]) {
  const [listenerId] = useState(() => nextPriceListenerId--);
  const watched = useSharedValue<CrossLine[]>([]);
  // By content: callbacks and arrays are often new in every render.
  const key = JSON.stringify(
    lines.flatMap((line, index) =>
      line.onCross && referenceLineForm(line) === "line" ? { index, id: line.id, value: line.value } : [],
    ),
  );
  // An effect, like the one that sets `lineValues`: the two describe the same list, and
  // reach the UI thread together only when written in the same go.
  useEffect(() => watched.set(JSON.parse(key)), [watched, key]);

  const isWatching = useRef(false);
  useEffect(() => {
    isWatching.current = true;
    return () => {
      isWatching.current = false;
    };
  }, []);
  const emitCross = useLatestCallback(
    (index: number, id: string | undefined, event: PriceCrossEvent) => {
      if (!isWatching.current) return;
      // The list may have changed since. A line that is gone gets nothing.
      const line =
        lines[index]?.id === id ? lines[index] : lines.find((other) => id !== undefined && other.id === id);
      if (line) line.onCross?.(event);
    },
  );
  return { listenerId, watched, emitCross };
}

/**
 * Calls `onCross` of the lines the price moves across.
 *
 * It listens to the app's `value` itself. A reaction would only see the last price of
 * a frame, next to lines that may have moved since the price did. This runs inside each
 * write, so every price is compared with the lines as they are at that moment, and
 * nothing else can make a line fire.
 */
export function usePriceCross(
  value: SharedValue<number>,
  lines: ReferenceLine[],
  /** Where each line is, by index, including one the user dropped elsewhere. */
  lineValues: SharedValue<number[]>,
  dragActive: SharedValue<boolean[]>,
) {
  const { listenerId, watched, emitCross } = useCrossCallbacks(lines);

  useEffect(() => {
    scheduleOnUI(() => {
      "worklet";
      const state: PriceCrossState = { price: NaN, lines: [] };
      crossLines(state, [], value.get());
      value.addListener(listenerId, () => {
        "worklet";
        const price = value.get();
        const values = lineValues.get();
        const isDragged = dragActive.get();
        const now = watched.get().map(({ index, id }) => ({
          index,
          id,
          value: isDragged[index] ? NaN : (values[index] ?? NaN),
        }));
        for (const { index, id, value: at, direction } of crossLines(state, now, price)) {
          scheduleOnRN(emitCross, index, id, { value: at, price, direction });
        }
      });
    });
    return () => {
      scheduleOnUI(() => {
        "worklet";
        value.removeListener(listenerId);
      });
    };
  }, [value, watched, lineValues, dragActive, listenerId, emitCross]);
}

/**
 * The same for the coins of `LiveChartSeries`: each is compared with every line, and the
 * event names the one that crossed.
 *
 * The prices are the app's own, which nothing but the feed changes. On a percentage or
 * indexed axis a line stands for another price in each coin, so there the lines are
 * converted. When the reference price moves, that is a line that moves.
 */
export function useSeriesPriceCross(
  series: SharedValue<SeriesConfig[]>,
  lines: ReferenceLine[],
  mode: PriceScaleMode,
  /** With `base: "visible"`: the drawn viewport, whose left edge has the reference prices. */
  viewport: { timestamp: SharedValue<number>; displayWindow: SharedValue<number> } | undefined,
) {
  const { listenerId, watched, emitCross } = useCrossCallbacks(lines);
  const end = viewport?.timestamp;
  const width = viewport?.displayWindow;

  useEffect(() => {
    scheduleOnUI(() => {
      "worklet";
      let states: Record<string, PriceCrossState> = {};
      const compare = () => {
        "worklet";
        // Only the coins there are now: one that comes back starts over.
        const next: typeof states = {};
        const all = watched.get();
        for (const item of series.get()) {
          const base = end && width ? basePriceAt(item, end.get() - width.get()) : ownBasePrice(item);
          const state = (next[item.id] = states[item.id] ?? { price: NaN, lines: [] });
          const now = all.map((line) => ({ ...line, value: fromAxisUnits(line.value ?? NaN, base, mode) }));
          for (const { index, id, direction } of crossLines(state, now, item.value)) {
            scheduleOnRN(emitCross, index, id, {
              value: all.find((line) => line.index === index)!.value,
              price: toAxisUnits(item.value, base, mode),
              direction,
              seriesId: item.id,
            });
          }
        }
        states = next;
      };
      compare();
      series.addListener(listenerId, compare);
    });
    return () => {
      scheduleOnUI(() => {
        "worklet";
        series.removeListener(listenerId);
      });
    };
  }, [series, watched, mode, end, width, listenerId, emitCross]);
}
