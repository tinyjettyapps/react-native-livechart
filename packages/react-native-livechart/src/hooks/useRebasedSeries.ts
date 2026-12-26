import { useDerivedValue, useSharedValue, type SharedValue } from "react-native-reanimated";

import { isRebased, toAxisUnits } from "../math/priceScale";
import { rebaseCandle } from "../math/visibleBase";
import type { PriceScaleMode, SeriesConfig } from "../types";

/** Each series measured from its own reference price. */
export function rebaseSeries(series: SeriesConfig[], mode: PriceScaleMode): SeriesConfig[] {
  "worklet";
  return series.map((item) => {
    const { candles, liveCandle } = item;
    const first = candles ? candles[0]?.open : item.data[0]?.value;
    const base = item.base ?? first ?? item.value;
    return {
      ...item,
      candles: candles?.map((candle) => rebaseCandle(candle, base, mode)),
      liveCandle: liveCandle && rebaseCandle(liveCandle, base, mode),
      data: item.data.map((point) => ({
        ...point,
        value: toAxisUnits(point.value, base, mode),
      })),
      value: toAxisUnits(item.value, base, mode),
    };
  });
}

/** `series` itself, unless the scale shows percentages or an index. */
export function useRebasedSeries(
  series: SharedValue<SeriesConfig[]>,
  mode: PriceScaleMode,
): SharedValue<SeriesConfig[]> {
  const isActive = isRebased(mode);
  const noSeries = useSharedValue<SeriesConfig[]>([]);
  const source = isActive ? series : noSeries;
  const rebased = useDerivedValue(() => rebaseSeries(source.get(), mode));
  return isActive ? rebased : series;
}
