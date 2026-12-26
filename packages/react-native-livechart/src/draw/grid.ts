import { GRID_METRICS_DEFAULTS, MAX_Y_LABELS } from "../constants";
import type { SkFont } from "@shopify/react-native-skia";
import { measureFontTextWidth } from "../lib/measureFontTextWidth";
import { lerp } from "../math/lerp";
import type { GridMetrics } from "../types";
import { fractionToPrice, priceToFraction } from "../math/priceScale";

/**
 * A label this close to its opacity takes it. Too little to see, and more than a pixel
 * of travel changes near the plot's edge: easing after each would redraw a chart whose
 * range keeps moving in every frame.
 */
const LANDED_ALPHA = 0.06;

export interface YAxisEntry {
  y: number;
  label: string;
  alpha: number;
}

export interface RightAnchoredYAxisColumnLayout {
  /** Shared left X for every label in the column. */
  labelX: number;
  /** Grid/reference-line end X immediately before the column gap. */
  gridEndX: number;
}

/** Width used by the painted right-anchored column, including fading entries. */
export function widestYAxisLabelWidth(entries: readonly YAxisEntry[], font: SkFont): number {
  "worklet";
  let width = 0;
  for (let i = 0; i < entries.length; i++) {
    width = Math.max(width, measureFontTextWidth(font, entries[i].label));
  }
  return width;
}

/**
 * Measure the widest Y-axis label and anchor the shared left-aligned column to
 * a fixed canvas-edge margin. Shared by the axis, reference-line and live-badge
 * worklets so their edges cannot drift apart.
 */
export function rightAnchoredYAxisColumnLayout(
  canvasWidth: number,
  entries: readonly YAxisEntry[],
  font: SkFont,
  labelRightMargin: number,
  gridEndGap = 0,
): RightAnchoredYAxisColumnLayout {
  "worklet";
  const maxTextW = widestYAxisLabelWidth(entries, font);
  const labelX = canvasWidth - labelRightMargin - maxTextW;
  return { labelX, gridEndX: labelX - gridEndGap };
}

/**
 * Fixed-count Y-axis: place exactly `count` price labels evenly **in pixels**
 * across the plot band — top = `displayMax`, bottom = `displayMin`. Values track
 * the live range each frame (no nice-number rounding), so the label count stays
 * constant while data streams in.
 *
 * `minGap` is a floor: the count drops to what fits when the plot is too short
 * to space `count` labels at least `minGap` px apart. Clamped to
 * `[2, MAX_Y_LABELS]`. Every entry is fully opaque — there's no per-line fade
 * because the count (and thus each line's pixel slot) doesn't change.
 */
export function fixedGridEntries(
  displayMax: number,
  valRange: number,
  chartH: number,
  padTop: number,
  count: number,
  minGap: number,
  formatValue: (v: number, tickStep?: number) => string,
  /** Lower bound of a logarithmic axis; absent on a linear one. */
  logMin?: number,
): YAxisEntry[] {
  "worklet";
  // minGap floor: at most `floor(chartH / minGap)` gaps fit ⇒ that many + 1 labels.
  const maxFit = Math.floor(chartH / minGap) + 1;
  let n = Math.min(count, maxFit, MAX_Y_LABELS);
  if (n < 2) n = 2;

  const stepPx = chartH / (n - 1);
  const stepVal = valRange / (n - 1);
  const entries: YAxisEntry[] = [];
  for (let i = 0; i < n; i++) {
    const y = padTop + i * stepPx;
    if (logMin !== undefined) {
      const val = fractionToPrice(i / (n - 1), logMin, displayMax, true);
      const next = fractionToPrice((i + 1) / (n - 1), logMin, displayMax, true);
      entries.push({ y, label: formatValue(val, val - next), alpha: 1 });
      continue;
    }
    const val = displayMax - i * stepVal;
    entries.push({ y, label: formatValue(val, stepVal), alpha: 1 });
  }
  return entries;
}

/**
 * Pick a nice Y-axis interval using TradingView's cycling divisor approach.
 * Hysteresis: once chosen, sticks until pixel spacing falls outside [0.5x, 4x] of minGap.
 */
export function pickInterval(
  valRange: number,
  pxPerUnit: number,
  minGap: number,
  prev: number,
): number {
  "worklet";
  if (!Number.isFinite(valRange) || !Number.isFinite(pxPerUnit)) return 0;
  if (prev > 0) {
    const px = prev * pxPerUnit;
    if (px >= minGap * 0.5 && px <= minGap * 4) return prev;
  }

  const divisorSets = [
    [2, 2.5, 2],
    [2, 2, 2.5],
    [2.5, 2, 2],
  ];
  let best = Infinity;
  for (let s = 0; s < divisorSets.length; s++) {
    const divs = divisorSets[s];
    let span = Math.pow(10, Math.ceil(Math.log10(valRange)));
    // `10 ** ceil(log10(Number.MAX_VALUE))` overflows even though the input is
    // finite. Starting from the range itself preserves a finite upper bound.
    if (!Number.isFinite(span) && valRange > 0) span = valRange;
    let i = 0;
    while ((span / divs[i % 3]) * pxPerUnit >= minGap) {
      span /= divs[i % 3];
      i++;
    }
    if (span < best) best = span;
  }
  if (best === Infinity) {
    return valRange / 5;
  }
  return best;
}

/**
 * Blend factor for fine (non-coarse) grid lines from pixel spacing.
 * Exposed for unit tests; matches `computeGridEntries` behaviour.
 */
export function fineLineTargetAlpha(finePx: number, minGap = 36): number {
  "worklet";
  const fineMin = minGap * 1.1;
  const fineMax = minGap * 1.7;
  if (finePx < fineMin) return 0;
  if (finePx >= fineMax) return 1;
  return (finePx - fineMin) / (fineMax - fineMin);
}

function divisible(val: number, interval: number): boolean {
  "worklet";
  const ratio = val / interval;
  // 1% tolerance for floating-point rounding in interval alignment
  return Math.abs(ratio - Math.round(ratio)) < 0.01;
}

/** Map data value → canvas Y (nested arrows inside worklets are not UI-thread-safe). */
function gridValueToY(
  val: number,
  displayMax: number,
  valRange: number,
  padTop: number,
  chartH: number,
): number {
  "worklet";
  return padTop + ((displayMax - val) / valRange) * chartH;
}

/**
 * Spacing of round prices between `low` and `high`, two rungs of the ladder, that keeps every label `minRatio` apart. The whole gap when nothing fits.
 */
function logPieceStep(low: number, high: number, minRatio: number): number {
  "worklet";
  const gap = high - low;
  const least = high * (1 - 1 / minRatio);
  const decade = Math.pow(10, Math.floor(Math.log10(least)));
  const lead = least / decade;
  let step = (lead <= 1 ? 1 : lead <= 2 ? 2 : lead <= 5 ? 5 : 10) * decade;
  // From 5 to 10, halves divide evenly where twos don't.
  if (Math.abs(gap / step - 2.5) < 1e-6) step = gap / 2;
  const count = gap / step;
  return count >= 1 && Math.abs(count - Math.round(count)) < 1e-6 ? step : gap;
}

/**
 * Round prices for a log axis, with the spacing each was placed at. They come
 * from a fixed ladder of round prices, refined where there is room, so a moving range
 * reveals and hides labels without reshuffling the ones in view.
 */
export function logGridMarks(
  min: number,
  max: number,
  /** Height of one e-fold (a factor of 2.718) in px. */
  pxPerRatio: number,
  minGap: number,
): { price: number; step: number }[] {
  "worklet";
  const marks: { price: number; step: number }[] = [];
  const minRatio = Math.exp(minGap / pxPerRatio);
  const isRefined = minRatio <= 2;
  // One spacing is used between two rungs, so closer rungs waste less room.
  const ladder =
    minRatio <= 1.2
      ? [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]
      : isRefined
        ? [1, 2, 5, 10]
        : minRatio <= 3
          ? [1, 3, 10]
          : [1, 10];
  const decades = Math.max(1, Math.ceil(Math.log10(minRatio) - 1e-9));
  let exponent = Math.floor(Math.log10(min) / decades) * decades;
  // The cap only guards against a range no axis can show.
  for (; Math.pow(10, exponent) <= max && marks.length < 200; exponent += decades) {
    const unit = Math.pow(10, exponent);
    for (let i = 0; i < ladder.length - 1; i++) {
      const low = ladder[i] * unit;
      const high = ladder[i + 1] * unit;
      if (high < min || low > max) continue;
      const step = isRefined ? logPieceStep(low, high, minRatio) : high - low;
      const count = Math.round((high - low) / step);
      for (let k = Math.max(0, Math.ceil((min - low) / step - 1e-9)); k < count; k++) {
        // Dropping float noise keeps a label under one key from frame to frame.
        const price = Number((low + k * step).toPrecision(12));
        if (price > max) break;
        marks.push({ price, step });
      }
    }
  }
  return marks;
}

/**
 * Compute grid entries with per-label alpha fading.
 * `labelAlphas` is mutated in place (persistent state across frames).
 */
export function computeGridEntries(
  displayMin: number,
  displayMax: number,
  canvasHeight: number,
  padTop: number,
  padBottom: number,
  prevInterval: number,
  labelAlphas: Record<number, number>,
  formatValue: (v: number, tickStep?: number) => string,
  dt: number,
  minGap = 36,
  grid?: GridMetrics,
  count = 0,
  intervalScale = 1,
  isLog = false,
): { entries: YAxisEntry[]; interval: number } {
  "worklet";
  grid ??= GRID_METRICS_DEFAULTS;
  const chartH = canvasHeight - padTop - padBottom;
  if (chartH <= 0) return { entries: [], interval: prevInterval };

  const valRange = displayMax - displayMin;
  if (valRange <= 0) return { entries: [], interval: prevInterval };

  const isLogGrid = isLog && displayMin > 0;

  // Fixed-count mode bypasses nice-interval picking and per-line fading. Leave
  // `prevInterval`/`labelAlphas` untouched so toggling back to the dynamic grid
  // resumes cleanly. Needs at least 2 labels (a high/low pair) to be meaningful;
  // count of 0 or 1 falls through to the dynamic nice-interval grid.
  if (count >= 2) {
    return {
      entries: fixedGridEntries(
        displayMax,
        valRange,
        chartH,
        padTop,
        count,
        minGap,
        formatValue,
        isLogGrid ? displayMin : undefined,
      ),
      interval: prevInterval,
    };
  }

  const fadeZone = 32;
  // Labels fade out as they reach the plot's top and bottom edges.
  const targets: Record<number, number> = {};
  let interval: number;
  let fine = 0;
  // Spacing around each log label; `fine` is the linear equivalent.
  const logSteps: Record<number, number> = {};
  const pxPerRatio = isLogGrid ? chartH / Math.log(displayMax / displayMin) : 0;

  if (isLogGrid) {
    // The spacing is kept until it has moved enough to matter, so labels hold
    // still while a live range breathes.
    const drift = prevInterval > 0 ? pxPerRatio / prevInterval : 0;
    interval = drift > 0.85 && drift < 1.18 ? prevInterval : pxPerRatio;
    const marks = logGridMarks(displayMin, displayMax, interval, minGap);
    for (let i = 0; i < marks.length; i++) {
      const { price } = marks[i];
      const y = padTop + priceToFraction(price, displayMin, displayMax, true) * chartH;
      const fromEdge = Math.min(y - padTop, canvasHeight - padBottom - y);
      logSteps[price] = marks[i].step;
      targets[price] = Math.max(0, Math.min(1, fromEdge / fadeZone));
    }
  } else {
    const pxPerUnit = chartH / valRange;

    let appliedIntervalScale = intervalScale;
    let scaledRange = valRange * appliedIntervalScale;
    let pxPerScaledUnit = pxPerUnit / appliedIntervalScale;
    // A positive finite multiplier can still overflow/underflow when combined
    // with the live range. Fall back to source-unit interval selection so an
    // unrepresentable display range cannot poison or freeze this UI worklet.
    if (
      !Number.isFinite(scaledRange) ||
      scaledRange <= 0 ||
      !Number.isFinite(pxPerScaledUnit) ||
      pxPerScaledUnit <= 0
    ) {
      appliedIntervalScale = 1;
      scaledRange = valRange;
      pxPerScaledUnit = pxPerUnit;
    }
    interval = pickInterval(
      scaledRange,
      pxPerScaledUnit,
      minGap,
      appliedIntervalScale === intervalScale ? prevInterval : 0,
    );
    const coarse = interval / appliedIntervalScale;
    fine = coarse / 2;
    const finePx = fine * pxPerUnit;
    const fineTarget = fineLineTargetAlpha(finePx, minGap);

    // Phase 1: compute target alpha for every grid line
    const first = Math.ceil(displayMin / fine) * fine;
    // Guard against a non-advancing loop. On a near-flat (but not bit-identical)
    // range, `fine` can drop below ulp(val), so `val += fine === val` and the loop
    // never terminates — freezing the UI thread, since this runs in a worklet every
    // frame. `stepResolves` skips the degenerate range (also catches fine === 0);
    // MAX_GRID_LINES is a hard backstop in case the step stalls mid-loop (real
    // grids only have a handful of lines, so it never bites normal data).
    const stepResolves = first + fine !== first;
    const MAX_GRID_LINES = 1000;
    for (
      let val = first, lineCount = 0;
      stepResolves && val <= displayMax && lineCount < MAX_GRID_LINES;
      val += fine, lineCount++
    ) {
      const y = gridValueToY(val, displayMax, valRange, padTop, chartH);
      /* istanbul ignore next -- y stays in chart band for v in [first, displayMax] with consistent toY */
      if (y < padTop - 2 || y > canvasHeight - padBottom + 2) continue;
      const isCoarse = divisible(val, coarse);

      const fromEdge = Math.min(y - padTop, canvasHeight - padBottom - y);
      const edgeAlpha =
        fromEdge >= fadeZone ? 1 : fromEdge <= 0 ? 0 : fromEdge / fadeZone;

      const target = (isCoarse ? 1 : fineTarget) * edgeAlpha;
      // Snap to the exact fine-grid multiple. Unlike a fixed decimal precision,
      // this keeps adjacent sub-1e-10 source values distinct while remaining
      // stable when the same line is recomputed on later frames.
      const key = Math.round(val / fine) * fine;
      targets[key] = target;
    }
  }

  // Phase 2: update tracked label alphas
  const keys = Object.keys(labelAlphas);
  for (let i = 0; i < keys.length; i++) {
    const key = Number(keys[i]);
    const alpha = labelAlphas[key];
    const target = targets[key] ?? 0;
    const speed = target >= alpha ? grid.fadeInSpeed : grid.fadeOutSpeed;
    let next = lerp(alpha, target, speed, dt);
    if (Math.abs(next - target) < LANDED_ALPHA) next = target;
    if (next < 0.01 && target === 0) {
      delete labelAlphas[key];
    } else {
      labelAlphas[key] = next;
    }
  }

  // New labels not yet tracked
  const targetKeys = Object.keys(targets);
  for (let i = 0; i < targetKeys.length; i++) {
    const key = Number(targetKeys[i]);
    /* istanbul ignore else -- key already tracked after phase 2 when targets repeat across frames */
    if (labelAlphas[key] === undefined) {
      /* istanbul ignore next -- targets keys always map to a number; ?? keeps types safe */
      labelAlphas[key] = (targets[key] ?? 0) * grid.fadeInSpeed;
    }
  }

  // Phase 3: build entries
  const entries: YAxisEntry[] = [];
  const allKeys = Object.keys(labelAlphas);
  for (let i = 0; i < allKeys.length; i++) {
    const key = Number(allKeys[i]);
    const alpha = labelAlphas[key];
    if (alpha < 0.02) continue;
    const val = key;
    const y = isLogGrid
      ? padTop + priceToFraction(val, displayMin, displayMax, true) * chartH
      : gridValueToY(val, displayMax, valRange, padTop, chartH);
    /* istanbul ignore next -- vertical clip; y stays in-band when val comes from tracked keys */
    if (y < padTop - 10 || y > canvasHeight - padBottom + 10) continue;
    entries.push({ y, label: formatValue(val, logSteps[key] ?? fine), alpha });
  }

  return { entries, interval };
}
