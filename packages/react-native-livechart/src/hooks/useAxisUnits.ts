import { useMemo } from "react";
import { useDerivedValue, useSharedValue, type SharedValue } from "react-native-reanimated";

import {
  formatIndexed,
  formatPercent,
  isRebased,
  isUsableBase,
  toAxisUnits,
} from "../math/priceScale";
import type {
  CandlePoint,
  LiveChartPoint,
  PriceScaleConfig,
  PriceScaleMode,
} from "../types";

/** The units a percentage or indexed axis shows. Absent on a price axis. */
export interface AxisUnits {
  mode: PriceScaleMode;
  base: SharedValue<number>;
  format: (value: number, tickStep?: number) => string;
}

export function resolvePriceScale(
  scale: PriceScaleMode | PriceScaleConfig | undefined,
): PriceScaleConfig {
  return typeof scale === "object" ? scale : { mode: scale ?? "linear" };
}

/** Text for a price on the axis, converted when the axis shows other units. */
export function formatAxisPrice(
  price: number,
  formatValue: (value: number) => string,
  units: AxisUnits | undefined,
): string {
  "worklet";
  if (!units || !isUsableBase(units.base.get())) return formatValue(price);
  return units.format(toAxisUnits(price, units.base.get(), units.mode));
}

export function useAxisUnits(
  mode: PriceScaleMode,
  base: number | undefined,
  format: PriceScaleConfig["format"],
  data: SharedValue<LiveChartPoint[]>,
  candles: SharedValue<CandlePoint[]> | undefined,
): AxisUnits | undefined {
  const isActive = isRebased(mode);
  // An unused scale must not follow the data feed.
  const noPoints = useSharedValue<LiveChartPoint[]>([]);
  const isFirstPointNeeded = isActive && base === undefined;
  const points = isFirstPointNeeded && !candles ? data : noPoints;
  const bars = isFirstPointNeeded ? candles : undefined;
  const baseValue = useDerivedValue(
    () => base ?? bars?.get()[0]?.open ?? points.get()[0]?.value ?? NaN,
  );
  return useMemo(
    () =>
      isActive
        ? {
            mode,
            base: baseValue,
            format: format ?? (mode === "percentage" ? formatPercent : formatIndexed),
          }
        : undefined,
    [isActive, mode, baseValue, format],
  );
}
