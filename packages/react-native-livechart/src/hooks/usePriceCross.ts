import { useEffect, useRef, useState } from "react";
import { useSharedValue, type SharedValue } from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";

import { crossLines, type PriceCrossState } from "../math/priceCross";
import { referenceLineForm } from "../math/referenceLines";
import type { PriceCrossEvent, ReferenceLine } from "../types";
import { useLatestCallback } from "./useLatestCallback";

// Apart from the price-range (-1,000,000…) and view-end (-2,000,000…) listener IDs.
let nextPriceListenerId = -3_000_000;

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
  const [listenerId] = useState(() => nextPriceListenerId--);
  const watched = useSharedValue<{ index: number; id?: string }[]>([]);
  // By content: callbacks and arrays are often new in every render.
  const key = JSON.stringify(
    lines.flatMap((line, index) =>
      line.onCross && referenceLineForm(line) === "line" ? { index, id: line.id } : [],
    ),
  );
  // An effect, like the one that sets `lineValues`: the two describe the same list, and
  // reach the UI thread together only when written in the same go.
  useEffect(() => watched.set(JSON.parse(key)), [watched, key]);

  const isWatching = useRef(false);
  const emitCross = useLatestCallback(
    (index: number, id: string | undefined, event: PriceCrossEvent) => {
      if (!isWatching.current) return;
      // The list may have changed since. A line that is gone gets nothing.
      const line =
        lines[index]?.id === id ? lines[index] : lines.find((other) => id !== undefined && other.id === id);
      if (line) line.onCross?.(event);
    },
  );

  useEffect(() => {
    isWatching.current = true;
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
      isWatching.current = false;
      scheduleOnUI(() => {
        "worklet";
        value.removeListener(listenerId);
      });
    };
  }, [value, watched, lineValues, dragActive, listenerId, emitCross]);
}
