import { useDerivedValue, useSharedValue, type SharedValue } from "react-native-reanimated";

import { isRebased, toAxisUnits } from "../math/priceScale";
import type { CandlePoint, PriceScaleMode, SeriesConfig } from "../types";

function rebaseCandle(candle: CandlePoint, base: number, mode: PriceScaleMode): CandlePoint {
  "worklet";
  return {
    ...candle,
    open: toAxisUnits(candle.open, base, mode),
    high: toAxisUnits(candle.high, base, mode),
    low: toAxisUnits(candle.low, base, mode),
    close: toAxisUnits(candle.close, base, mode),
  };
}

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
