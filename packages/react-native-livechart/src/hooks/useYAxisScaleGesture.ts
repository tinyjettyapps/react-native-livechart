import type { SkFont } from "@shopify/react-native-skia";
import { useMemo } from "react";
import {
  Gesture,
  type ComposedGesture,
  type GestureType,
} from "react-native-gesture-handler";
import {
  cancelAnimation,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import type { ResolvedYAxisConfig } from "../core/resolveConfig";
import { writeGestureRange } from "../core/gestureRangeOwnership";
import type { ChartEngineLayout } from "../core/useLiveChartEngine";
import { rightAnchoredYAxisColumnLayout, type YAxisEntry } from "../draw/grid";
import type { ChartPadding } from "../draw/line";
import type { ChartScale } from "../types";
import { scaleRange } from "../math/priceScale";

/**
 * How far (px) a finger on the price axis moves before the axis takes the touch.
 * Below a parent ScrollView's own threshold, yet enough for a second finger to land
 * and make it a pinch.
 */
const CLAIM_DISTANCE = 4;

/** Preserve private scale state across gesture/axis toggles on a mounted chart. */
export function useYAxisScaleValue(external?: SharedValue<number>) {
  const internal = useSharedValue(1);
  return external ?? internal;
}

/** The reserved gutter, or the actual measured price column when it floats. */
export function isYAxisScaleHit(
  x: number,
  y: number,
  width: number,
  height: number,
  padding: ChartPadding,
  side: "left" | "right",
  floating: boolean,
  labelRightMargin: number | undefined,
  entries: readonly YAxisEntry[],
  font: SkFont,
): boolean {
  "worklet";
  if (
    width <= 0 ||
    height <= 0 ||
    x < 0 ||
    x > width ||
    y < padding.top ||
    y >= height - padding.bottom
  )
    return false;
  if (side === "left") return x < padding.left;
  let left = width - padding.right;
  if (floating || labelRightMargin !== undefined) {
    // Matches YAxisOverlay: floating labels sit 6px off the canvas edge.
    const column = rightAnchoredYAxisColumnLayout(
      width,
      entries,
      font,
      labelRightMargin ?? 6,
    );
    left = Math.min(left, column.labelX);
  }
  return x >= Math.max(padding.left, left);
}

/** Log-space clamping avoids overflow even for very large drag translations. */
export function draggedYAxisScale(
  start: number,
  dy: number,
  distance: number,
  min: number,
  max: number,
): number {
  "worklet";
  const validStart = Number.isFinite(start) && start > 0 ? start : 1;
  const logScale =
    Math.log(Math.max(min, Math.min(max, validStart))) + dy / distance;
  return Math.max(
    min,
    Math.min(
      max,
      Math.exp(Math.max(Math.log(min), Math.min(Math.log(max), logScale))),
    ),
  );
}

/**
 * Scale explicit price bounds about their midpoint by `factor` (> 1 widens).
 * Returns `range` unchanged when the result would be degenerate or overflow.
 */
export function scaledPriceRange(
  range: Pick<ChartScale, "min" | "max">,
  factor: number,
  isLog = false,
): Pick<ChartScale, "min" | "max"> {
  "worklet";
  const [min, max] = scaleRange(range.min, range.max, factor, isLog);
  return Number.isFinite(min) && Number.isFinite(max) && min < max
    ? { min, max }
    : range;
}

type Options = {
  engine: Pick<ChartEngineLayout, "canvasWidth" | "canvasHeight" | "isLog"> & {
    wake?: () => void;
  };
  padding: ChartPadding;
  axis: ResolvedYAxisConfig | null;
  floating?: boolean;
  entries: SharedValue<YAxisEntry[]> | null;
  font: SkFont;
  scale: SharedValue<number>;
  /** Existing plot gesture graph, including pinch. */
  gesture: GestureType | ComposedGesture;
  /** Interactive chart overlays retain their normal tap/drag behavior. */
  deferHit?: (x: number, y: number) => boolean;
  onStart?: () => void;
  active?: SharedValue<boolean>;
  /**
   * Explicit price bounds (see `priceScroll`). While gesture-owned, a drag
   * scales these about their midpoint instead of `scale`, and a double-tap
   * clears them along with the scale.
   */
  range?: SharedValue<Pick<ChartScale, "min" | "max"> | null>;
  rangeGestureOwned?: SharedValue<boolean>;
  /**
   * Fingers on the whole chart, counted by the pinch. A finger that lands here while
   * another is on the plot looks like a first touch to this gesture.
   */
  fingers?: SharedValue<number>;
};

/** Owns gutter drags; fails immediately everywhere else. */
export function useYAxisScaleGesture({
  engine,
  padding,
  axis,
  floating = false,
  entries,
  font,
  scale,
  gesture,
  deferHit,
  onStart,
  active,
  range,
  rangeGestureOwned,
  fingers,
}: Options) {
  const startScale = useSharedValue(1);
  // Gesture-owned bounds at touch-down; null scales `scale` instead.
  const startRange = useSharedValue<Pick<ChartScale, "min" | "max"> | null>(null);
  const startY = useSharedValue(0);
  const startX = useSharedValue(0);
  const armed = useSharedValue(false);
  const claimed = useSharedValue(false);
  const { canvasWidth, canvasHeight, isLog, wake } = engine;
  const { left, right, top, bottom } = padding;
  const side = axis?.side ?? "right";
  const labelRightMargin = axis?.labelRightMargin;
  const config = axis?.scaleGesture;
  const enabled = config != null;
  const minScale = config?.minScale ?? 0.25;
  const maxScale = config?.maxScale ?? 10;
  const dragDistance = config?.dragDistance ?? 160;
  const doubleTapReset = config?.doubleTapReset ?? true;

  const axisGesture = useMemo(() => {
    if (!enabled) return null;
    const hit = (x: number, y: number) => {
      "worklet";
      return (
        isYAxisScaleHit(
          x,
          y,
          canvasWidth.get(),
          canvasHeight.get(),
          { left, right, top, bottom },
          side,
          floating,
          labelRightMargin,
          entries?.get() ?? [],
          font,
        ) && !deferHit?.(x, y)
      );
    };
    const pan = Gesture.Manual()
      .onTouchesDown((event, manager) => {
        "worklet";
        const touch = event.allTouches[0];
        if (event.numberOfTouches !== 1 || !touch || !hit(touch.x, touch.y)) {
          armed.set(false);
          manager.fail();
          return;
        }
        // A Manual recognizer owns the entire down→up lifecycle. A Pan with
        // manualActivation can overwrite activation while beginning its native
        // recognition, so it cannot reliably claim a gutter touch.
        // Exclusive below keeps the entire plot graph waiting while this pair is
        // undecided, and hands it the touch when a second finger lands.
        // Native touch moves can arrive before the ACTIVE/onStart event. Seed
        // the drag here so the first move cannot reuse a previous drag's scale.
        cancelAnimation(scale);
        startScale.set(scale.get());
        startRange.set(range && rangeGestureOwned?.get() ? range.get() : null);
        startX.set(touch.x);
        startY.set(touch.y);
        armed.set(true);
        claimed.set(false);
        active?.set(true);
        manager.begin();
      })
      .onStart(() => {
        "worklet";
        wake?.();
        active?.set(true);
        onStart?.();
      })
      .onTouchesMove((event, manager) => {
        "worklet";
        const touch = event.allTouches[0];
        if (!armed.get() || !touch) return;
        if (!claimed.get()) {
          const dx = touch.x - startX.get();
          const dy = touch.y - startY.get();
          if (Math.hypot(dx, dy) < CLAIM_DISTANCE) return;
          if (fingers && fingers.get() > 1) {
            armed.set(false);
            manager.fail();
            return;
          }
          claimed.set(true);
          manager.activate();
        }
        const fromScale = startScale.get();
        const nextScale = draggedYAxisScale(
          fromScale,
          touch.y - startY.get(),
          dragDistance,
          minScale,
          maxScale,
        );
        const fromRange = startRange.get();
        if (fromRange !== null && range && rangeGestureOwned?.get()) {
          // A panned window scales in place by the same step the absolute scale
          // takes, so repeated drags stay within [minScale, maxScale] overall
          // instead of compounding. The tick ignores `scale` while the range is
          // applied, so updating it only keeps that running total.
          const validFrom =
            Number.isFinite(fromScale) && fromScale > 0 ? fromScale : 1;
          writeGestureRange(
            range,
            rangeGestureOwned,
            scaledPriceRange(fromRange, nextScale / validFrom, isLog),
          );
        }
        scale.set(nextScale);
      })
      .onTouchesUp((_event, manager) => {
        "worklet";
        if (armed.get()) {
          armed.set(false);
          // A tap here belongs to the axis too, not to the plot behind it.
          if (!claimed.get()) manager.activate();
          manager.end();
        }
      })
      .onTouchesCancelled((_event, manager) => {
        "worklet";
        armed.set(false);
        manager.fail();
      })
      .onFinalize(() => {
        "worklet";
        armed.set(false);
        active?.set(false);
      });
    const reset = Gesture.Tap()
      .enabled(doubleTapReset)
      .numberOfTaps(2)
      .maxDistance(16)
      .onTouchesDown((event, manager) => {
        "worklet";
        const touch = event.allTouches[0];
        if (event.numberOfTouches !== 1 || !touch || !hit(touch.x, touch.y))
          manager.fail();
      })
      .onEnd((_event, success) => {
        "worklet";
        if (!success) return;
        wake?.();
        cancelAnimation(scale);
        if (range && rangeGestureOwned?.get()) {
          // Land the scale in one step so the display range eases from the
          // panned window to the fit (see `resetChartView`).
          range.set(null);
          rangeGestureOwned.set(false);
          scale.set(Math.max(minScale, Math.min(maxScale, 1)));
        } else {
          scale.set(
            withTiming(Math.max(minScale, Math.min(maxScale, 1)), {
              duration: 240,
            }),
          );
        }
        onStart?.();
      });
    return Gesture.Simultaneous(pan, reset);
  }, [
    enabled,
    canvasWidth,
    canvasHeight,
    isLog,
    left,
    right,
    top,
    bottom,
    side,
    floating,
    labelRightMargin,
    entries,
    font,
    deferHit,
    scale,
    range,
    rangeGestureOwned,
    fingers,
    startRange,
    startScale,
    startX,
    startY,
    armed,
    claimed,
    wake,
    onStart,
    active,
    minScale,
    maxScale,
    dragDistance,
    doubleTapReset,
  ]);
  return useMemo(
    () => (axisGesture ? Gesture.Exclusive(axisGesture, gesture) : gesture),
    [axisGesture, gesture],
  );
}
