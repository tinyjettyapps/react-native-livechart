import { useEffect } from "react";
import {
  Easing,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

/** A `pulse.mode: "onUpdate"` ring. */
export interface UpdatePulse {
  /** 0 → 1 while it plays, resting at 1 (no ring). */
  progress: SharedValue<number>;
  /** `Date.now()` of the last start. */
  startedAt: SharedValue<number>;
}

/** Only the Reanimated animation runs, so a still dot costs nothing. */
export function useUpdatePulse(): UpdatePulse {
  const progress = useSharedValue(1);
  const startedAt = useSharedValue(0);
  // Unmounting or hiding the screen cancels the animation half way. Rest it, or
  // the ring would count as playing for good.
  useEffect(() => () => progress.set(1), [progress]);
  return { progress, startedAt };
}

/** Play one pulse, unless the last one is still playing or began within `interval` ms. */
export function startUpdatePulse(
  progress: SharedValue<number>,
  startedAt: SharedValue<number>,
  duration: number,
  interval: number,
): void {
  "worklet";
  // A non-finite duration would never finish.
  if (!(duration > 0) || progress.get() < 1) return;
  const now = Date.now();
  const elapsed = now - startedAt.get();
  // Negative after the device's clock was set back.
  if (elapsed >= 0 && elapsed < interval) return;
  startedAt.set(now);
  progress.set(0);
  progress.set(withTiming(1, { duration, easing: Easing.linear }));
}
