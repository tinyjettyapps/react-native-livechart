import { useRef } from "react";
import { useDerivedValue, useSharedValue } from "react-native-reanimated";

import type { SkFont } from "@shopify/react-native-skia";
import { GRID_METRICS_DEFAULTS, MS_PER_FRAME_60FPS } from "../constants";
import type { ChartEngineLayout } from "../core/useLiveChartEngine";
import { computeGridEntries, type YAxisEntry } from "../draw/grid";
import type { ChartPadding } from "../draw/line";
import { hasSameItems } from "../lib/hasSameItems";
import type { GridMetrics } from "../types";
import { isUsableBase, toAxisUnits } from "../math/priceScale";
import type { AxisUnits } from "./useAxisUnits";

/**
 * Compute Y-axis grid entries (values + labels) with animated fade-in/out.
 * Uses `computeGridEntries` to pick nice intervals and track label alpha for
 * smooth transitions when the value range changes.
 */
export function useYAxis(
  engine: ChartEngineLayout,
  padding: ChartPadding,
  formatValue: (v: number, tickStep?: number) => string,
  font: SkFont,
  minGap = 36,
  gridMetrics: GridMetrics = GRID_METRICS_DEFAULTS,
  count = 0,
  intervalScale = 1,
  /** Set when the axis shows percentages or an index instead of prices. */
  axisUnits?: AxisUnits,
) {
  const prevInterval = useSharedValue(0);
  const labelAlphas = useSharedValue<Record<number, number>>({});
  // Only the price range moves this axis. Capturing `engine` would also rebuild it
  // on every clock step and eased live value.
  const { displayMin, displayMax, canvasHeight, isLog } = engine;

  const published = useRef({ entries: [] as YAxisEntry[] });
  const yAxisEntries = useDerivedValue(() => {
    const dt = MS_PER_FRAME_60FPS;

    // SharedValue payloads may be frozen after crossing the JS/UI boundary.
    // Copy before computeGridEntries adds, updates, or removes label keys.
    const previousAlphas = labelAlphas.get();
    const alphas: Record<number, number> = {};
    const previousKeys = Object.keys(previousAlphas);
    for (let i = 0; i < previousKeys.length; i++) {
      const key = Number(previousKeys[i]);
      alphas[key] = previousAlphas[key];
    }
    // Percentages are proportional to prices, so picking round ones only needs
    // the bounds converted; the lines land at the same heights.
    const base = axisUnits ? axisUnits.base.get() : 0;
    const units = axisUnits && isUsableBase(base) ? axisUnits : undefined;
    const result = computeGridEntries(
      units ? toAxisUnits(displayMin.get(), base, units.mode) : displayMin.get(),
      units ? toAxisUnits(displayMax.get(), base, units.mode) : displayMax.get(),
      canvasHeight.get(),
      padding.top,
      padding.bottom,
      prevInterval.get(),
      alphas,
      units ? units.format : formatValue,
      dt,
      minGap,
      gridMetrics,
      count,
      units ? 1 : intervalScale,
      isLog,
    );

    prevInterval.set(result.interval);
    // This derived value also reads the cache. Only publish actual changes so
    // a settled axis doesn't keep scheduling itself with fresh object identities.
    const nextKeys = Object.keys(alphas);
    let cacheChanged = nextKeys.length !== previousKeys.length;
    for (let i = 0; i < nextKeys.length && !cacheChanged; i++) {
      const key = Number(nextKeys[i]);
      if (alphas[key] !== previousAlphas[key]) cacheChanged = true;
    }
    if (cacheChanged) labelAlphas.set(alphas);

    // Writing `labelAlphas` runs this once more. The same list again keeps that run
    // from redrawing the chart.
    if (!hasSameItems(published.current.entries, result.entries)) {
      published.current.entries = result.entries;
    }
    return published.current.entries;
  });

  return { yAxisEntries, font };
}
