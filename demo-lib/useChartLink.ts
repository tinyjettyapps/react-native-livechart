import { useMemo } from "react";
import type { ViewportConfig } from "react-native-livechart";
import { useSharedValue, type SharedValue } from "react-native-reanimated";

export interface ChartLink {
  viewport: ViewportConfig;
  yRangeScale: SharedValue<number>;
  scrubTime: SharedValue<number | null>;
}

/** What charts share so that scrolling, zooming, stretching or scrubbing one does it to all. */
export function useChartLink(): ChartLink {
  const end = useSharedValue<number | null>(null);
  const window = useSharedValue<number | null>(null);
  const yRangeScale = useSharedValue(1);
  const scrubTime = useSharedValue<number | null>(null);
  return useMemo(
    () => ({
      // Smoothing is each chart's own too, and would leave the others behind a pinch.
      viewport: { end, window, windowSmoothing: false },
      yRangeScale,
      scrubTime,
    }),
    [end, window, yRangeScale, scrubTime],
  );
}
