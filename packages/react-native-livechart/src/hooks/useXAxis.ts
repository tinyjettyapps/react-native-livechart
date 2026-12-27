import { useEffect, useRef } from "react";
import { useDerivedValue, useSharedValue } from "react-native-reanimated";

import type { SkFont } from "@shopify/react-native-skia";
import type { ChartEngineLayout } from "../core/useLiveChartEngine";
import type { ChartPadding } from "../draw/line";
import { formatTime as defaultFormatTime, formatTimeTick } from "../lib/format";
import { hasSameItems } from "../lib/hasSameItems";
import { makeLabelWidthCache, measureLabelWidth } from "../lib/measureFontTextWidth";
import { toChartTime, type ClosedHours } from "../math/closedHours";
import { CLOCK_WINDOW, TICK_CLOCK, timeStep, timeTicks, type TimeTicks } from "../math/intervals";

export interface XAxisEntry {
  x: number;
  label: string;
  alpha: number;
  /** The `TICK_` value of a built-in date. Dates win over the clock times next to them. */
  starts?: number;
}

/** What is known of the label at one time. */
interface AxisLabel {
  alpha: number;
  text: string;
  /** For the built-in text of wide windows, the `TICK_` value it was made for. */
  starts?: number;
}
type LabelCache = Record<number, AxisLabel>;

/** The labels' times, and all that they depend on. */
interface AxisTicks extends TimeTicks {
  window: number;
  width: number;
  minGap: number;
  closedHours: ClosedHours | null;
  step: number;
  minSeconds: number;
  /** Per tick, its time as the label cache knows it. */
  keys: number[];
}

/** Share of what is left that a label fades per run. */
const FADE = 0.08;

/**
 * Build a fresh label cache that re-formats every tick's `text` with
 * `formatTime`, preserving each entry's `alpha`. The cache (see {@link useXAxis})
 * formats each tick once for allocation reasons; this refreshes it when the
 * `formatTime` prop changes. Returns a NEW object (and new entry objects) rather
 * than mutating `cache` in place — the cache is also read inside the derived
 * value worklet, and mutating an already-serialized object from the JS thread
 * is unsafe under Reanimated's worklet model. Replacing the SharedValue with a
 * fresh object propagates cleanly to the UI thread.
 */
export function reformatXAxisLabels(
  cache: LabelCache,
  formatTime: (t: number) => string,
): LabelCache {
  const next: LabelCache = {};
  for (const key in cache) {
    next[key] = { alpha: cache[key].alpha, text: formatTime(Number(key) / 100) };
  }
  return next;
}

function xAxisKeyIsTarget(key: number, targetKeys: number[]): boolean {
  "worklet";
  for (let i = 0; i < targetKeys.length; i++) {
    if (targetKeys[i] === key) return true;
  }
  return false;
}

/** Insertion sort — worklet-safe, no callback functions. */
export function insertionSortByX(arr: XAxisEntry[]) {
  "worklet";
  for (let i = 1; i < arr.length; i++) {
    const item = arr[i];
    let j = i - 1;
    while (j >= 0 && arr[j].x > item.x) {
      /* istanbul ignore next -- worklet instrumentation under-counts swaps; insertionSort.test.ts covers behaviour */
      arr[j + 1] = arr[j];
      /* istanbul ignore next */
      j--;
    }
    arr[j + 1] = item;
  }
}

export function useXAxis(
  engine: ChartEngineLayout,
  padding: ChartPadding,
  formatTime: (t: number) => string,
  font: SkFont,
  minGap = 60,
  /** Tick keys and labels are real times; only their positions skip closed hours. */
  closedHours: ClosedHours | null = null,
) {
  const labelAlphas = useSharedValue<LabelCache>({});
  const lastMinGap = useSharedValue(minGap);
  // Only the clock and the window move the time axis. Capturing `engine` would also
  // rebuild it on every eased value or price-range step.
  const { canvasWidth, canvasHeight, timestamp, displayWindow, timeWindow, frameGate } =
    engine;

  // A tick's key encodes its time, so its label is formatted once (below) and
  // never re-formatted per frame — an allocation optimization. That assumes
  // `formatTime` is stable; if the consumer swaps it at runtime, already-cached
  // labels would otherwise keep their old text until they scroll off-window.
  // Rebuild the cache with the new formatter (alphas preserved, so no fade
  // restart) whenever the formatter identity changes.
  useEffect(() => {
    labelAlphas.set(reformatXAxisLabels(labelAlphas.get(), formatTime));
  }, [formatTime, labelAlphas]);

  const widthCache = useRef(makeLabelWidthCache());
  const published = useRef({ entries: [] as XAxisEntry[] });
  // The ticks stay the same until the window changes or reaches the next one.
  const known = useRef<AxisTicks>({
    window: 0, width: 0, minGap: 0, closedHours: null, step: 0, minSeconds: 0,
    ticks: [], from: 0, to: 0, keys: [],
  });
  const isDefaultFormat = formatTime === defaultFormatTime;
  const xAxisEntries = useDerivedValue(() => {
    // Labels fade by themselves when a linked chart is pinched, so they need their own stop.
    const last = published.current.entries;
    if (frameGate?.get() === false && last.length > 0) return last;
    const w = canvasWidth.get();
    const h = canvasHeight.get();
    if (w === 0 || h === 0) return [] as XAxisEntry[];

    const now = timestamp.get();
    // `displayWindow` animates toward `timeWindow`; it positions the labels so
    // the zoom slides smoothly. `targetWindow` is the settled destination and
    // decides *which* labels exist — see the note on ChartEngineLayout.timeWindow
    // and issue #126. Reading the animating window for selection makes the tick
    // cadence depend on the prior window (the asymptotic lerp lands just off the
    // `niceTimeInterval` bucket boundary, which the round window values sit on).
    const windowSecs = displayWindow.get();
    const targetWindow = timeWindow.get();
    const winStart = now - windowSecs;
    const targetWinStart = now - targetWindow;

    const chartLeft = padding.left;
    const chartRight = w - padding.right;
    const chartW = chartRight - chartLeft;
    /* istanbul ignore next -- defensive; Reanimated test mock rarely executes this guard with non-zero w/h */
    if (chartW <= 0) return [] as XAxisEntry[];

    // Config changes must settle in this run: a paused or parked engine may
    // publish no more frames to finish fading the previous tick set.
    const gapChanged = !Object.is(lastMinGap.get(), minGap);
    if (gapChanged) lastMinGap.set(minGap);

    const fadeZone = 50;

    // Pick the step from the *target* window duration so the cadence is stable
    // and independent of the window we're animating from. The ticks are anchored to
    // the target window too; positioning below still uses the animating
    // `winStart`/`windowSecs` for a smooth transition.
    const axis = known.current;
    if (
      axis.window !== targetWindow || axis.width !== chartW ||
      axis.minGap !== minGap || axis.closedHours !== closedHours
    ) {
      const step = timeStep(targetWindow, chartW, minGap, closedHours);
      const minSeconds = closedHours ? (minGap / chartW) * targetWindow : 0;
      // A pinch changes the window on every frame, but the step only now and then.
      if (axis.step !== step || axis.minSeconds !== minSeconds || axis.closedHours !== closedHours) {
        axis.to = -Infinity;
      }
      Object.assign(axis, { window: targetWindow, width: chartW, minGap, closedHours, step, minSeconds });
    }
    // Written so that a NaN on either side looks again: the next time can be a good one.
    if (!(targetWinStart >= axis.from && now <= axis.to)) {
      const found = timeTicks(closedHours, targetWinStart, now, axis.step, axis.minSeconds);
      const keys: number[] = [];
      for (let i = 0; i < found.ticks.length; i++) keys.push(Math.round(found.ticks[i].time * 100));
      Object.assign(axis, found, { keys });
    }
    const { ticks, keys: targetKeys } = axis;
    // Only the built-in text knows dates; an app's formatter can tell them by the time.
    const showsDates = isDefaultFormat && targetWindow > CLOCK_WINDOW;

    // SharedValue payloads may be frozen after crossing the JS/UI boundary.
    // Work on a fresh cache (including fresh entries) so adding/removing keys
    // and updating alpha never mutates the serialized value returned by get().
    const previousAlphas = labelAlphas.get();
    const alphas: LabelCache = {};
    const previousKeys = Object.keys(previousAlphas);
    for (let i = 0; i < previousKeys.length; i++) {
      const key = Number(previousKeys[i]);
      const previous = previousAlphas[key];
      alphas[key] = { alpha: previous.alpha, text: previous.text, starts: previous.starts };
    }
    let cacheChanged = false;

    // Create labels for new keys only. A key encodes its time, so the formatted
    // text only changes when it starts or stops being a date — re-formatting every
    // frame would churn strings for the GC. The cache itself is copied above to keep
    // SharedValue payloads immutable after they cross the JS/UI boundary.
    for (let i = 0; i < targetKeys.length; i++) {
      const key = targetKeys[i];
      const starts = showsDates ? ticks[i].starts : undefined;
      if (!alphas[key] || alphas[key].starts !== starts) {
        const text = starts === undefined ? formatTime(key / 100) : formatTimeTick(key / 100, starts);
        alphas[key] = { alpha: alphas[key]?.alpha ?? 0, text, starts };
        cacheChanged = true;
      }
    }

    // Update alphas
    const allKeys = Object.keys(alphas);
    for (let i = 0; i < allKeys.length; i++) {
      const key = Number(allKeys[i]);
      const label = alphas[key];
      const time = toChartTime(closedHours, key / 100);
      const x = chartLeft + ((time - winStart) / windowSecs) * chartW;

      const fromLeft = x - chartLeft;
      const fromRight = chartRight - x;
      const fromEdge = Math.min(fromLeft, fromRight);
      const edgeAlpha =
        fromEdge >= fadeZone ? 1 : fromEdge <= 0 ? 0 : fromEdge / fadeZone;

      const isTarget = xAxisKeyIsTarget(key, targetKeys);
      const target = isTarget ? edgeAlpha : 0;
      const left = target - label.alpha;
      // Near an edge the target moves as the chart follows live. A step that only shrinks
      // with what is left trails it for seconds, redrawing every frame, so it has a minimum.
      const step = Math.max(Math.abs(left) * FADE, 0.02);
      const next =
        gapChanged || Math.abs(left) <= step ? target : label.alpha + Math.sign(left) * step;

      // Only a key that left the target set is deleted once it has faded out. A
      // target key can sit at alpha 0 (the set spans one interval past each edge,
      // outside the plot); deleting it would re-create it on the next run and
      // write `labelAlphas`, this mapper's own input, every frame.
      if (next < 0.01 && !isTarget) {
        delete alphas[key];
        cacheChanged = true;
      } else {
        // The entry is already a private copy, so updating alpha cannot mutate
        // the serialized cache held by the SharedValue.
        if (label.alpha !== next) cacheChanged = true;
        label.alpha = next;
      }
    }

    // Publish only a changed final cache so this derived value cannot keep
    // waking itself after the engine sleeps. Off-screen target keys are retained
    // above; this equality check also guards against other no-op cache updates.
    if (cacheChanged && !sameXAxisLabels(previousAlphas, alphas)) {
      labelAlphas.set(alphas);
    }

    // Collect visible labels
    const raw: XAxisEntry[] = [];
    const visibleKeys = Object.keys(alphas);
    for (let i = 0; i < visibleKeys.length; i++) {
      const key = Number(visibleKeys[i]);
      const label = alphas[key];
      /* istanbul ignore next -- alpha band skip is timing-sensitive under RTL + Reanimated mocks */
      if (label.alpha < 0.02) continue;
      const time = toChartTime(closedHours, key / 100);
      const x = chartLeft + ((time - winStart) / windowSecs) * chartW;
      /* istanbul ignore next -- horizontal clip; x stays in-band for consistent time keys */
      if (x < chartLeft - 20 || x > chartRight) continue;
      raw.push({ x, label: label.text, alpha: label.alpha, starts: label.starts });
    }

    // Worklet-safe sort (no callback)
    insertionSortByX(raw);

    // Overlap resolution: keep the higher-alpha label when two collide, or else the bigger unit
    const drawn: XAxisEntry[] = [];
    for (let i = 0; i < raw.length; i++) {
      const entry = raw[i];
      const textW = measureLabelWidth(font, entry.label, widthCache.current);
      const left = entry.x - textW / 2;
      if (drawn.length > 0) {
        const prev = drawn[drawn.length - 1];
        const prevW = measureLabelWidth(font, prev.label, widthCache.current);
        const prevRight = prev.x + prevW / 2;
        if (left < prevRight + 8) {
          if (
            entry.alpha > prev.alpha ||
            (entry.alpha === prev.alpha && (entry.starts ?? TICK_CLOCK) > (prev.starts ?? TICK_CLOCK))
          ) {
            drawn[drawn.length - 1] = entry;
          }
          continue;
        }
      }
      drawn.push(entry);
    }

    // Writing `labelAlphas` runs this once more. The same list again keeps that run
    // from redrawing the chart.
    if (!hasSameItems(published.current.entries, drawn)) published.current.entries = drawn;
    return published.current.entries;
  });

  return { xAxisEntries, font };
}

export function sameXAxisLabels(
  previous: LabelCache,
  next: LabelCache,
): boolean {
  "worklet";
  const keys = Object.keys(next);
  if (keys.length !== Object.keys(previous).length) return false;
  for (let i = 0; i < keys.length; i++) {
    const key = Number(keys[i]);
    if (!previous[key] || previous[key].alpha !== next[key].alpha || previous[key].text !== next[key].text || previous[key].starts !== next[key].starts) return false;
  }
  return true;
}
