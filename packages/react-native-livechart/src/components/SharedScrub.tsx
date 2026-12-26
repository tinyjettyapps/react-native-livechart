import { useEffect } from "react";
import {
  startMapper,
  stopMapper,
  useAnimatedReaction,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnUI } from "react-native-worklets";

import { toChartTime, toRealTime, type ClosedHours } from "../math/closedHours";

/** Clears the shared time, unless another chart has taken it over since. */
export function releaseSharedTime(
  sharedTime: SharedValue<number | null>,
  publishedTime: SharedValue<number | null>,
): void {
  "worklet";
  const time = publishedTime.get();
  if (time === null) return;
  publishedTime.set(null);
  if (sharedTime.get() === time) sharedTime.set(null);
}

/**
 * Links one chart's crosshair to `scrub.sharedTime`. The finger's own handler writes
 * the time as it moves, so the other charts show it in the same frame. This follows
 * it, and writes the time when it changes under a finger that rests. Mounted only on
 * charts with a shared time, so the rest pay nothing for it.
 */
export function SharedScrub({
  sharedTime,
  closedHours,
  latch,
  scrubTime,
  scrubGestureActive,
  latchedTime,
  publishedTime,
  freeY,
  frameGate,
}: {
  /** Real time in unix seconds, unlike the chart's own times. */
  sharedTime: SharedValue<number | null>;
  closedHours: ClosedHours | null;
  /** Whether lifting the finger leaves the crosshair up. */
  latch: boolean;
  scrubTime: SharedValue<number>;
  scrubGestureActive: SharedValue<boolean>;
  latchedTime: SharedValue<number>;
  /** What this chart last wrote, to tell its own time from another chart's. */
  publishedTime: SharedValue<number | null>;
  /** Height of the horizontal guide, which stays with the finger. */
  freeY: SharedValue<number> | undefined;
  /** While `false` the chart is not drawing, so it stops following. */
  frameGate?: SharedValue<boolean>;
}) {
  // Says what it writes, which a reaction can't: the crosshair then moves after it, in
  // the same frame as the chart under the finger.
  useEffect(() => {
    const mapperId = startMapper(
      () => {
        "worklet";
        if (scrubGestureActive.get() || frameGate?.get() === false) return;
        if (!(latch && latchedTime.get() >= 0)) releaseSharedTime(sharedTime, publishedTime);
        const followed = sharedTime.get();
        latchedTime.set(followed === null ? -1 : toChartTime(closedHours, followed));
        if (followed !== publishedTime.get()) freeY?.set(-1);
      },
      [scrubGestureActive, sharedTime, frameGate],
      (freeY ? [latchedTime, freeY] : [latchedTime]) as SharedValue[],
    );
    return () => stopMapper(mapperId);
  }, [closedHours, frameGate, freeY, latch, latchedTime, publishedTime, scrubGestureActive, sharedTime]);

  useAnimatedReaction(
    () => ({
      isTouched: scrubGestureActive.get(),
      time: scrubTime.get(),
      shared: sharedTime.get(),
    }),
    ({ isTouched, time, shared }, previous) => {
      if (!isTouched) return;
      const isNew = time !== previous?.time;
      if (time < 0) {
        if (isNew) releaseSharedTime(sharedTime, publishedTime);
      } else if (isNew || shared === null) {
        // With fingers on two charts the last one to move wins. Answering the
        // other chart's time with our own would never settle, but a time cleared
        // by the other finger lifting is ours to fill in again.
        const own = toRealTime(closedHours, time);
        publishedTime.set(own);
        sharedTime.set(own);
      }
    },
  );

  // A chart removed under the finger never sees it lift.
  useEffect(
    () => () => {
      if (!latch) scheduleOnUI(releaseSharedTime, sharedTime, publishedTime);
    },
    [latch, sharedTime, publishedTime],
  );

  return null;
}
