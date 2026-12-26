import { useEffect, useRef, type RefObject } from "react";
import type { View } from "react-native";
import { useDerivedValue, useSharedValue, type SharedValue } from "react-native-reanimated";

import { watchOffscreen } from "../core/offscreenWatcher";

/**
 * The gate for the chart's frame work: the app's own `isFrameLoopActive`, and with
 * `pauseOffscreen` also whether the chart is on the screen. Give `rootRef` to the
 * chart's outer view. Coming and going writes a shared value, so nothing renders.
 */
export function useOffscreenPause(
  pauseOffscreen: boolean,
  isFrameLoopActive: SharedValue<boolean> | undefined,
): { rootRef: RefObject<View | null>; frameGate: SharedValue<boolean> | undefined } {
  const rootRef = useRef<View>(null);
  const isOnscreen = useSharedValue(true);
  const combined = useDerivedValue(
    () => isOnscreen.get() && isFrameLoopActive?.get() !== false,
    [isOnscreen, isFrameLoopActive],
  );

  useEffect(() => {
    if (!pauseOffscreen) return;
    const stop = watchOffscreen(
      () => rootRef.current,
      (next) => isOnscreen.set(next),
    );
    return () => {
      stop();
      isOnscreen.set(true);
    };
  }, [pauseOffscreen, isOnscreen]);

  return { rootRef, frameGate: pauseOffscreen ? combined : isFrameLoopActive };
}
