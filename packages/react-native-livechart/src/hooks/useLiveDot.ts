import { useDerivedValue, type SharedValue } from "react-native-reanimated";
import { engineWhen } from "../core/idleEngine";
import type {
  ChartEngineScroll,
  SingleEngineState,
} from "../core/useLiveChartEngine";
import { livePriceY, type ChartPadding } from "../draw/line";
import { priceToFraction } from "../math/priceScale";

/**
 * Derive the live dot position (right edge of the chart, mapped to current value).
 * Returns `{ dotX, dotY, indicatorValue, isFollowingViewEdge }` as shared values.
 * Coordinates are set to `-100` (off-screen sentinel) when canvas dimensions are
 * unavailable. `dotY` leaves the canvas when the price is outside the plot (see
 * {@link livePriceY}).
 *
 * With `followViewEdge` + `edgeValue`, the dot (and the value line that shares
 * `dotY`) tracks the visible window's right-edge price while scrolled back, so it
 * stays aligned with a `followViewEdge` badge instead of marking the live value.
 * Buffered/controlled lines keep the dot on their latest recorded point while
 * it is inside the visible time window; edge-following resumes outside it.
 *
 * With `trackWhileParked` (`dot.trackWhileParked`), the dot instead tracks the
 * **true live point's x** while scrolled back / overscrolled (`viewEnd`
 * frozen), and hides once the live point leaves the visible window.
 * `followViewEdge` wins when both are set — an edge-pinned dot must stay
 * aligned with its badge.
 */
export function useLiveDot(
  engine: SingleEngineState & ChartEngineScroll,
  padding: ChartPadding,
  edgeValue?: SharedValue<number>,
  followViewEdge = false,
  trackWhileParked = false,
  /** Keep the dot on recorded geometry when the viewport includes future space. */
  shouldOmitTipBeyondData = false,
) {
  const { canvasWidth, canvasHeight, displayMin, displayMax, displayValue, isLog, easesRange } =
    engine;
  // By default the dot sits at the right edge at the eased live value. Only a
  // recorded or parked tip needs its position in the window, so only then connect
  // to the data, the clock and the window.
  const tipEngine = engineWhen(shouldOmitTipBeyondData, engine);
  const parkable =
    !followViewEdge && (shouldOmitTipBeyondData || trackWhileParked);
  const parkedEngine = parkable ? engine : null;
  const visibleRecordedTip = useDerivedValue(() => {
    if (!shouldOmitTipBeyondData) {
      return null;
    }
    const data = tipEngine.data.value;
    const last = data[data.length - 1];
    const win = tipEngine.displayWindow.value;
    const end = tipEngine.timestamp.value;
    const chartW = tipEngine.canvasWidth.value - padding.left - padding.right;
    if (!last || win <= 0 || chartW <= 0) {
      return null;
    }
    // The clock moves in steps of up to a pixel, so a new point is often just ahead.
    const lead = parkedEngine?.viewEnd.value == null ? win / chartW : 0;
    if (last.time < end - win || last.time > end + lead) {
      return null;
    }
    return {
      x: padding.left + Math.min((last.time - (end - win)) / win, 1) * chartW,
      value: last.value,
    };
  });
  const isFollowingViewEdge = useDerivedValue(
    () => followViewEdge && visibleRecordedTip.value === null,
  );

  // A line with no synthetic tip ends at its recorded price. Share that value
  // with the badge so its text, the value line, and the dot stay aligned even
  // while the engine's live value is still easing toward a new tick.
  const indicatorValue = useDerivedValue(() => {
    const tip = visibleRecordedTip.value;
    if (tip) {
      return tip.value;
    }
    if (isFollowingViewEdge.value && edgeValue) {
      return edgeValue.value;
    }
    if (shouldOmitTipBeyondData) {
      const data = tipEngine.data.value;
      const last = data[data.length - 1];
      if (last && last.time <= tipEngine.timestamp.value) return last.value;
    }
    return displayValue.value;
  });

  const dotX = useDerivedValue(() => {
    const w = canvasWidth.value;
    if (w === 0) return -100;
    const right = w - padding.right;
    const tip = visibleRecordedTip.value;
    if (tip) {
      return tip.x;
    }
    // Buffered or parked windows can put the last point before the plot edge.
    // Track its real x so a pan doesn't lose the dot, and hide it only once
    // the point leaves the window.
    if (
      parkedEngine &&
      (shouldOmitTipBeyondData || parkedEngine.viewEnd.value != null)
    ) {
      const data = parkedEngine.data.value;
      const last = data[data.length - 1];
      const win = parkedEngine.displayWindow.value;
      const chartW = w - padding.left - padding.right;
      if (!last || win <= 0 || chartW <= 0) return -100;
      const x =
        padding.left +
        ((last.time - (parkedEngine.timestamp.value - win)) / win) * chartW;
      // While following live, a feed whose clock runs ahead is still at the edge.
      if (x > right) return parkedEngine.viewEnd.value == null ? right : -100;
      return x < padding.left ? -100 : x;
    }
    return right;
  });

  const dotY = useDerivedValue(() => {
    const h = canvasHeight.value;
    if (h === 0) return -100;
    const chartH = h - padding.top - padding.bottom;
    const dMin = displayMin.value;
    const dMax = displayMax.value;
    const valRange = dMax - dMin;
    if (valRange === 0) return padding.top + chartH / 2;
    return livePriceY(
      padding.top + priceToFraction(indicatorValue.value, dMin, dMax, isLog) * chartH,
      padding,
      h,
      easesRange,
    );
  });

  return { dotX, dotY, indicatorValue, isFollowingViewEdge } as const;
}
