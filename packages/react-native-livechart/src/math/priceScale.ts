import type { PriceScaleMode } from "../types";
import { lerp } from "./lerp";

/** Prices this far below the axis are off-plot; keeps a log of zero finite. */
const LOG_FLOOR = 1e-6;

/** A log axis needs positive bounds. Anything else is drawn linearly. */
function isLogRange(min: number, isLog: boolean): boolean {
  "worklet";
  return isLog && min > 0;
}

/**
 * Where a price sits on the axis: 0 at `max` (plot top), 1 at `min` (bottom).
 * Every price-to-pixel projection goes through this. `min` must differ from `max`.
 */
export function priceToFraction(
  price: number,
  min: number,
  max: number,
  isLog = false,
): number {
  "worklet";
  if (!isLogRange(min, isLog)) return (max - price) / (max - min);
  return Math.log(max / Math.max(price, min * LOG_FLOOR)) / Math.log(max / min);
}

/** Inverse of {@link priceToFraction}. */
export function fractionToPrice(
  fraction: number,
  min: number,
  max: number,
  isLog = false,
): number {
  "worklet";
  if (!isLogRange(min, isLog)) return max - fraction * (max - min);
  return max * Math.pow(min / max, fraction);
}

/**
 * Grow or shrink a range about its middle, in axis distance: a log range grows by
 * the same ratio on both sides, so it can't reach zero.
 */
export function scaleRange(
  min: number,
  max: number,
  factor: number,
  isLog = false,
): [number, number] {
  "worklet";
  const grow = (factor - 1) / 2;
  return [
    fractionToPrice(1 + grow, min, max, isLog),
    fractionToPrice(-grow, min, max, isLog),
  ];
}

/** Move a range down by `slide`, a share of its height. Its height stays the same. */
export function slideRange(
  min: number,
  max: number,
  slide: number,
  isLog = false,
): [number, number] {
  "worklet";
  if (slide === 0) return [min, max];
  return [
    fractionToPrice(1 + slide, min, max, isLog),
    fractionToPrice(slide, min, max, isLog),
  ];
}

/**
 * The slide nearest to `slide` that keeps a price at least `margin` from either end.
 * `at` is where the price sits without one (see {@link priceToFraction}).
 */
export function slideToShow(at: number, slide: number, margin: number): number {
  "worklet";
  return Math.min(Math.max(slide, at - 1 + margin), at - margin);
}

/** Keep a positive range at least `minRange` wide and at most `maxValue` high. */
export function boundLogRange(
  min: number,
  max: number,
  minRange: number | undefined,
  maxValue: number | undefined,
): { min: number; max: number } {
  "worklet";
  const top = maxValue !== undefined && maxValue > min ? maxValue : Infinity;
  if (minRange !== undefined && Number.isFinite(minRange) && Math.min(max, top) - min < minRange) {
    // Bounds `minRange` apart whose geometric centre stays where it was, so the
    // lower one stays above zero.
    const half = minRange / 2;
    const center = min * max;
    min = center / (half + Math.sqrt(half * half + center));
    max = min + minRange;
  }
  if (max > top) {
    min *= top / max;
    max = top;
  }
  return { min, max };
}

/** The fitted range of a log axis: the linear fit's margins, applied as ratios. */
export function fitLogRange(
  dataMin: number,
  dataMax: number,
  exaggerate: boolean | undefined,
  minRange: number | undefined,
  maxValue: number | undefined,
  scale: number,
): { min: number; max: number } {
  "worklet";
  const ratio = Math.log(dataMax / dataMin);
  // A flat line still needs a range to sit in the middle of.
  const margin = ratio > 0 ? ratio * (exaggerate ? 0.01 : 0.12) : exaggerate ? 0.0005 : 0.005;
  const fit = boundLogRange(
    dataMin * Math.exp(-margin),
    dataMax * Math.exp(margin),
    minRange,
    maxValue,
  );
  const [min, max] = scaleRange(fit.min, fit.max, scale, true);
  if (!(min > 0 && max > min && Number.isFinite(max))) return fit;
  return boundLogRange(min, max, undefined, maxValue);
}

/** Ease a log axis bound toward `target`, landing once within half a pixel. */
export function easeLogBound(
  current: number,
  target: number,
  speed: number,
  dt: number,
  logUnitsPerPixel: number,
): number {
  "worklet";
  if (!(current > 0)) return target;
  const end = Math.log(target);
  const next = lerp(Math.log(current), end, speed, dt);
  return Math.abs(end - next) <= logUnitsPerPixel / 2 ? target : Math.exp(next);
}

export function isRebased(mode: PriceScaleMode): boolean {
  "worklet";
  return mode === "percentage" || mode === "indexedTo100";
}

export function isUsableBase(base: number): boolean {
  "worklet";
  return Number.isFinite(base) && base !== 0;
}

/** A price in the units a percentage or indexed axis shows. */
export function toAxisUnits(
  price: number,
  base: number,
  mode: PriceScaleMode,
): number {
  "worklet";
  if (!isRebased(mode) || !isUsableBase(base)) return price;
  // Dividing by the magnitude keeps "up" positive for a negative base.
  const change = ((price - base) / Math.abs(base)) * 100;
  return mode === "indexedTo100" ? change + 100 : change;
}

/** The price a value on a percentage or indexed axis stands for. Undoes {@link toAxisUnits}. */
export function fromAxisUnits(value: number, base: number, mode: PriceScaleMode): number {
  "worklet";
  if (!isRebased(mode) || !isUsableBase(base)) return value;
  const change = mode === "indexedTo100" ? value - 100 : value;
  return base + (change / 100) * Math.abs(base);
}

/** A value in axis units, after its reference price moved from `from` to `to`. */
export function moveBase(value: number, from: number, to: number, mode: PriceScaleMode): number {
  "worklet";
  if (from === to || !isUsableBase(from) || !isUsableBase(to)) return value;
  return toAxisUnits(fromAxisUnits(value, from, mode), to, mode);
}

/** Enough decimals to tell neighbouring grid labels apart; two without a grid. */
function decimalsFor(tickStep: number | undefined): number {
  "worklet";
  if (tickStep === undefined || !(tickStep > 0)) return 2;
  let decimals = 0;
  // 2.5 needs one decimal although its magnitude suggests none.
  while (decimals < 6 && Math.abs(tickStep - Number(tickStep.toFixed(decimals))) > tickStep * 1e-6) {
    decimals++;
  }
  return decimals;
}

export function formatIndexed(value: number, tickStep?: number): string {
  "worklet";
  return value.toFixed(decimalsFor(tickStep));
}

export function formatPercent(value: number, tickStep?: number): string {
  "worklet";
  const text = value.toFixed(decimalsFor(tickStep));
  const rounded = Number(text);
  // A tiny loss rounds to "-0.00".
  if (rounded === 0) return `${text.replace("-", "")}%`;
  return `${rounded > 0 ? "+" : ""}${text}%`;
}
