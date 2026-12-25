import { useEffect } from "react";
import {
  Easing,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

/**
 * Progress of a `pulse.mode: "onUpdate"` ring: 0 → 1 while it plays, resting at
 * 1 (no ring). Only the Reanimated animation runs, so a still dot costs nothing.
 */
export function useUpdatePulse(): SharedValue<number> {
  const progress = useSharedValue(1);
  // Unmounting or hiding the screen cancels the animation half way. Rest it, or
  // the ring would count as playing for good.
  useEffect(() => () => progress.set(1), [progress]);
  return progress;
}

/** Play one pulse, unless one is already playing. */
export function startUpdatePulse(
  progress: SharedValue<number>,
  duration: number,
): void {
  "worklet";
  // A non-finite duration would never finish.
  if (!(duration > 0) || progress.get() < 1) return;
  progress.set(0);
  progress.set(withTiming(1, { duration, easing: Easing.linear }));
}
