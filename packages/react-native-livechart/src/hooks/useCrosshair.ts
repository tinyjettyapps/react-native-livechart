import { type SkFont } from "@shopify/react-native-skia";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { Gesture } from "react-native-gesture-handler";
import {
  useAnimatedReaction,
  useDerivedValue,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import { BADGE_METRICS_DEFAULTS, X_AXIS_LABEL_OFFSET_Y } from "../constants";
import { engineWhen } from "../core/idleEngine";
import type { ResolvedScrubActionConfig } from "../core/resolveConfig";
import type { SingleEngineState } from "../core/useLiveChartEngine";
import { type ChartPadding } from "../draw/line";
import { lineGapContainsData, previousLineValueAtTime } from "../draw/lineGap";
import { makeLabelWidthCache } from "../lib/measureFontTextWidth";
import { indicatorReadings, type IndicatorReading, type IndicatorReadouts } from "../math/indicators";
import { interpolateAtTime } from "../math/interpolate";
import {
  pickCandleGapAtTime,
  previousCandleCloseAtTime,
} from "../math/candleGaps";
import { pickCandleAtTime } from "../math/pickCandle";
import type {
  BadgeMetrics,
  CandleGap,
  CandlePoint,
  LiveChartPalette,
  Marker,
  ScrubActionPoint,
  ScrubIndicator,
  ScrubPoint,
} from "../types";
import {
  clampPlotX,
  computeActionBadgeLayout,
  computeCandleTooltipLayout,
  computeCrosshairOpacity,
  computeLatestPointX,
  computeLineGapTooltipLayout,
  computeScrubDotY,
  inPlotY,
  computeScrubTime,
  computeTimeBadgeLayout,
  computeValueAtY,
  deriveCrosshairTooltipSingle,
  HIDDEN_ACTION_BADGE,
  HIDDEN_TIME_BADGE,
  HIDDEN_TOOLTIP,
  pointInRect,
  resolveScrubHitSlop,
  SCRUB_ACTIVATE_X_PX,
  SCRUB_FAIL_Y_PX,
  snapPrice,
  snapScrubXToCandleCenter,
  startPlainScrub,
  type ActionBadgeLayout,
  type CrosshairState,
  type TimeBadgeLayout,
  type TooltipLayout,
  type TooltipRow,
  updatePlainScrub,
} from "./crosshairShared";
import {
  delayedPanTouchCancelled,
  delayedPanTouchDown,
  delayedPanTouchMove,
  delayedPanTouchUp,
  resetDelayedPanGuard,
  shouldStartDelayedPan,
} from "./delayedPanGuard";
import { useFields } from "./useFields";
import { useScrubMarkers, type ScrubMarkerOptions } from "./useScrubMarkers";

import { useLatestCallback } from "./useLatestCallback";
import { toRealTime, type ClosedHours } from "../math/closedHours";

const ACTION_HIT_SLOP = 6;
const RETICLE_HIT = 14;

/**
 * Movement (px) a scrub-action *tap* (place / press / dismiss) may travel before
 * it's treated as a drag — the Tap's `maxDistance`. ~Touch slop, so a finger that
 * jitters a few px still registers as a tap rather than failing.
 */
const SCRUB_ACTION_TAP_SLOP = 10;

/**
 * Default press-hold (ms) before the live scrub / lock-adjust pan activates in
 * scrub-action ("order ticket") mode. A quick tap places or acts on the reticle;
 * the scrub crosshair only appears on a deliberate hold, so a tap never flashes
 * it. Overridden by an explicit `scrub.panGestureDelay`.
 */
const SCRUB_ACTION_PRESS_HOLD_MS = 200;

/** Clamp a Y pixel to the plot's vertical bounds. */
/* istanbul ignore next -- worklet, called only from UI-thread gesture handlers */
function clampPlotY(
  y: number,
  padTop: number,
  canvasHeight: number,
  padBottom: number,
): number {
  "worklet";
  return Math.min(canvasHeight - padBottom, Math.max(padTop, y));
}

export type { CrosshairState, TooltipLayout } from "./crosshairShared";
export type { ScrubPoint };

export {
  computeCandleTooltipLayout,
  computeCrosshairOpacity,
  computeLineGapTooltipLayout,
  computeScrubTime,
  computeTooltipLayout,
  computeTooltipLayoutMulti,
  deriveCrosshairTooltipSingle,
  deriveScrubValueSingle,
  HIDDEN_TOOLTIP,
} from "./crosshairShared";

export interface CrosshairChartOpts {
  /** Track finger Y for the optional free-crosshair guides. */
  freeCrosshair?: boolean;
  mode: "line" | "candle";
  candles?: SharedValue<CandlePoint[]>;
  liveCandle?: SharedValue<CandlePoint | null>;
  candleWidthSecs?: number;
  gaps?: CandleGap[];
  bridgeNoTrades?: boolean;
  bridgeUnavailable?: boolean;
  bridgeUnknown?: boolean;
  /** Values of the chart's indicators. Omitted when it has none. */
  indicators?: SharedValue<IndicatorReadouts>;
  /** Space (px) between the price plot and the time axis: volume bars and panels. */
  belowPlot?: number;
  /** `scrub.sharedTime`. {@link SharedScrub} copies it to and from this crosshair. */
  sharedTime?: SharedValue<number | null>;
  /** Hours the chart leaves out. Only `sharedTime` needs them, to hold real time. */
  closedHours?: ClosedHours | null;
}

/** Stable empty gap list so the crosshair worklets that capture it aren't
 *  re-registered on every render when the chart has no gaps. */
const EMPTY_GAPS: CandleGap[] = [];
const NO_READINGS: IndicatorReading[] = [];
const NO_INDICATORS: ScrubIndicator[] = [];
const NO_ROWS: TooltipRow[] = [];

/** What the finger's X points at. */
interface CrosshairSnapshot {
  x: number;
  time: number;
  candle: CandlePoint | null;
  gap: CandleGap | null;
  value: number | null;
  opacity: number;
  dotY: number;
  layout: TooltipLayout;
  indicators: ScrubIndicator[];
}

/** One object for as long as nothing is selected, so nothing after it runs. */
const IDLE_SNAPSHOT: CrosshairSnapshot = {
  x: -1,
  time: -1,
  candle: null,
  gap: null,
  value: null,
  opacity: 0,
  dotY: -1,
  layout: HIDDEN_TOOLTIP,
  indicators: NO_INDICATORS,
};
const SNAPSHOT_FIELDS = [
  "time", "candle", "gap", "value", "opacity", "dotY", "layout", "indicators",
] as const;

/** The order ticket's locked reticle. */
interface LockSnapshot {
  price: number | null;
  y: number;
  time: number;
  candle: CandlePoint | null;
  badge: ActionBadgeLayout;
  timeLayout: TimeBadgeLayout;
}

const IDLE_LOCK: LockSnapshot = {
  price: null,
  y: -1,
  time: -1,
  candle: null,
  badge: HIDDEN_ACTION_BADGE,
  timeLayout: HIDDEN_TIME_BADGE,
};
const LOCK_FIELDS = ["price", "y", "time", "candle", "badge", "timeLayout"] as const;

/** Tooltip rows of the indicators drawn over the prices. */
function indicatorTooltipRows(
  readings: IndicatorReading[],
  formatValue: (value: number) => string,
): TooltipRow[] {
  "worklet";
  const rows: TooltipRow[] = [];
  for (const { panel, label, value, color } of readings) {
    if (panel === null) rows.push({ text: `${label} ${formatValue(value)}`, color });
  }
  return rows;
}

function scrubIndicatorValues(readings: IndicatorReading[]): ScrubIndicator[] {
  "worklet";
  if (readings.length === 0) return NO_INDICATORS;
  return readings.map(({ label, value }) => ({ label, value }));
}

function resolveCrosshairSettings(
  chartOpts: CrosshairChartOpts | undefined,
  scrubAction: ResolvedScrubActionConfig | null | undefined,
  onScrubAction: ((point: ScrubActionPoint) => void) | undefined,
  clampToPlot: boolean,
) {
  const hasScrubAction = scrubAction != null;
  return {
    hasScrubAction,
    clampPlainScrubToPlot: clampToPlot && !hasScrubAction,
    hasOnScrubAction: onScrubAction != null,
    dismissOnTapOutside: scrubAction?.dismissOnTapOutside ?? false,
    dismissOnAction: scrubAction?.dismissOnAction ?? false,
    snapIncrement: scrubAction?.snap,
    actionIcon: scrubAction?.icon ?? "+",
    actionShowText: scrubAction?.text ?? true,
    hasTimeBadge: scrubAction?.timeBadge ?? false,
    isCandleMode: chartOpts?.mode === "candle",
    candlesSV: chartOpts?.candles,
    liveCandleSV: chartOpts?.liveCandle,
    candleWidthSecs: chartOpts?.candleWidthSecs ?? 60,
    chartGaps: chartOpts?.gaps ?? EMPTY_GAPS,
    bridgeNoTrades: chartOpts?.bridgeNoTrades ?? false,
    bridgeUnavailable: chartOpts?.bridgeUnavailable ?? false,
    bridgeUnknown: chartOpts?.bridgeUnknown ?? false,
    readoutsSV: chartOpts?.indicators,
    belowPlot: chartOpts?.belowPlot ?? 0,
    sharedTime: chartOpts?.sharedTime,
    closedHours: chartOpts?.closedHours ?? null,
  };
}

/**
 * Single-series crosshair + scrub. Use `useCrosshairSeries` for `LiveChartSeries`.
 */
export function useCrosshair(
  engine: SingleEngineState,
  paddingInput: ChartPadding,
  _palette: LiveChartPalette,
  formatValue: (v: number) => string,
  formatTime: (t: number) => string,
  font: SkFont,
  enabled: boolean,
  onScrub?: (point: ScrubPoint | null) => void,
  chartOpts?: CrosshairChartOpts,
  /** Press-and-hold delay (ms) before scrubbing activates. 0 = immediate. */
  panGestureDelay = 0,
  onGestureStart?: () => void,
  onGestureEnd?: () => void,
  /** Scrub-action ("order ticket") config; `null`/omitted disables lock mode. */
  scrubAction?: ResolvedScrubActionConfig | null,
  onScrubAction?: (point: ScrubActionPoint) => void,
  /** Badge geometry (gutter margins / pad) for the action pill. */
  badgeMetrics: BadgeMetrics = BADGE_METRICS_DEFAULTS,
  /**
   * Worklet predicate: true when a tap at (x, y) lands on another interactive
   * overlay (a marker, or a pressable reference-line badge). The scrub-action tap
   * defers to it (no reticle placed) so that overlay's tap handler can act.
   * Omitted when nothing coexists.
   */
  deferTapHit?: (x: number, y: number) => boolean,
  /** Where the tooltip pill sits relative to the scrub line. Default `"side"`. */
  tooltipPlacement: "side" | "top" | "bottom" | "point" = "side",
  /** Render the value row in the default tooltip. Default `true`. */
  tooltipShowValue = true,
  /** Render the time row in the default tooltip. Default `true`. */
  tooltipShowTime = true,
  /** Gap (px) between the tooltip and the plot edge it's pinned to. Default `8`. */
  tooltipMargin = 8,
  /**
   * Height (px) of a bottom band to exclude from scrub recognition — the
   * axis-drag "grab the time ruler" strip, so a drag there scrolls instead of
   * scrubbing (and a vertical drag falls through to the parent). `0` = no
   * exclusion (the default; scrub covers the whole plot).
   */
  scrubBottomExclude = 0,
  /**
   * True while the time-scroll pan owns the touch. The hold-to-scrub pan refuses
   * to activate while set, so a drag that already started scrolling can never
   * mature into a scrub (see `delayedPanGuard.shouldStartDelayedPan`).
   */
  scrollActive?: SharedValue<boolean>,
  /**
   * Reject plain-scrub starts beyond either horizontal plot edge and clamp
   * active drags to those bounds. Scrub-action behavior is unchanged.
   * Default `false`.
   */
  clampToPlot = false,
  /**
   * Candle mode: quantize the plain-scrub X to the hovered candle's center
   * before it enters `scrubX` (`scrub.snapToCandles`). No-op in line mode.
   * Default `false`.
   */
  snapToCandles = false,
  /** Candle mode: fires once per candle the crosshair enters, `null` on exit. */
  onScrubCandleChange?: (candle: CandlePoint | null) => void,
  markerOptions?: ScrubMarkerOptions,
  /** Price-axis ownership also guards against stale native long-press events. */
  axisScaleActive?: SharedValue<boolean>,
  /** Buffered line charts must not expose synthetic prices in future space. */
  shouldClampToLatestPoint = false,
  /**
   * Hold the crosshair at its scrubbed time once the finger lifts, until a tap
   * clears it (`scrub.latch`). Plain scrub only; scrub-action owns the tap.
   */
  latch = false,
  /**
   * Move the crosshair by the finger's delta instead of placing it under the
   * finger (`scrub.tracking: "relative"`). Plain scrub only.
   */
  relativeTracking = false,
  /** Set while a finger holds a drawing. That touch must not scrub or move the order ticket. */
  drawingGrab?: Pick<SharedValue<object | null>, "get">,
  /** Set while a finger is on a panel's edge, which it may be about to drag. */
  panelGrabbed?: SharedValue<string | null>,
): CrosshairState & {
  scrubGestureActive: SharedValue<boolean>;
  latchedTime: SharedValue<number>;
  publishedTime: SharedValue<number | null>;
  lockTime: SharedValue<number>;
  scrubIndicators: SharedValue<ScrubIndicator[]>;
  hitTestActionBadge: (x: number, y: number) => boolean;
} {
  // Config objects may be recreated without changing the plot geometry. Keep
  // worklet closures and gestures stable until an actual inset changes.
  const { top, right, bottom, left } = paddingInput;
  const padding = useMemo(
    () => ({ top, right, bottom, left }),
    [top, right, bottom, left],
  );
  const scrubPointerX = useSharedValue(-1);
  const scrubPointerY = useSharedValue(-1);
  // `scrub.latch`: the time the crosshair is held at after the finger lifts, or
  // -1 when nothing is held. Time, not pixels — the held reading belongs to its
  // candle, which keeps moving left as the chart scrolls.
  const latchedTime = useSharedValue(-1);
  // `scrub.sharedTime`: what this chart last wrote to it.
  const publishedTime = useSharedValue<number | null>(null);
  // Relative tracking: the crosshair's X before candle snapping (snapping it
  // would swallow small steps) and where the finger was at the last event.
  const trackedX = useSharedValue(-1);
  const lastTouchX = useSharedValue(0);
  const lastTouchY = useSharedValue(0);
  const hasFreeCrosshair = chartOpts?.freeCrosshair ?? false;
  const scrubGestureActive = useSharedValue(false);
  // Tracks whether the active scrub phase actually began, so a tap that never
  // activates doesn't emit a spurious onGestureEnd.
  const gestureStarted = useSharedValue(false);
  // Guard state for RNGH's delayed-pan post-lift activation on iOS. The shared
  // lifecycle helpers are also used by LiveChartSeries and unit-tested directly.
  const fingerDown = useSharedValue(false);
  const panActivated = useSharedValue(false);
  // Where and when the current touch went down, for overlay arbitration and
  // the stationary-hold / stale-timer guards (see delayedPanGuard).
  const downX = useSharedValue(0);
  const downY = useSharedValue(0);
  const downAtMs = useSharedValue(0);
  // Latched once the finger leaves the hold slop: this touch is a drag, so its
  // long-press timer must not be honored even if it still fires.
  const holdBroken = useSharedValue(false);
  // Inert stand-in so the guard always has a latch to read when the controller
  // wires no time-scroll (hooks must be created unconditionally).
  const noScrollActive = useSharedValue(false);
  const scrollActiveSV = scrollActive ?? noScrollActive;
  // Where the crosshair line should start (canvas Y) so it stops at a top-pinned
  // custom tooltip instead of running through it. -1 = no top tooltip → the line
  // starts at padding.top. Written by CustomTooltipOverlay, read by CrosshairOverlay.
  const tooltipLineTop = useSharedValue(-1);

  // Scrub-action lock state. Created unconditionally (hooks must be), but the
  // lock gestures are only wired by the controller when `scrubAction` is set.
  const lockActive = useSharedValue(false);
  const lockX = useSharedValue(-1);
  // The chosen PRICE is the source of truth (frozen on place/drag); the reticle's
  // screen Y is re-derived from it each frame (see `lockY` below) so the level
  // tracks the price as the axis rescales instead of drifting under a fixed pixel.
  const lockPriceValue = useSharedValue<number | null>(null);
  const {
    hasScrubAction,
    clampPlainScrubToPlot,
    hasOnScrubAction,
    dismissOnTapOutside,
    dismissOnAction,
    snapIncrement,
    actionIcon,
    actionShowText,
    hasTimeBadge,
    isCandleMode,
    candlesSV,
    liveCandleSV,
    candleWidthSecs,
    chartGaps,
    bridgeNoTrades,
    bridgeUnavailable,
    bridgeUnknown,
    readoutsSV,
    belowPlot,
    sharedTime,
    closedHours,
  } = resolveCrosshairSettings(
    chartOpts,
    scrubAction,
    onScrubAction,
    clampToPlot,
  );

  // Keep the pointer separate so a held scrub follows new data and viewport changes.
  const clampsToLatestPoint =
    shouldClampToLatestPoint && !isCandleMode && !hasScrubAction;
  // Whether the crosshair can be up without a finger on this chart.
  const canHold = latch || sharedTime !== undefined;
  // The pointer alone decides X unless it is held at a time or clamped to the
  // newest point.
  const { data, canvasWidth, displayWindow, timestamp } = engineWhen(
    canHold || clampsToLatestPoint,
    engine,
  );
  const scrubX = useDerivedValue(() => {
    if (canHold && !scrubGestureActive.get()) {
      let held = latchedTime.get();
      if (held < 0) return -1;
      if (clampsToLatestPoint) {
        // Another chart's time can be a moment past this one's newest point.
        const points = data.get();
        if (points.length === 0) return -1;
        held = Math.min(held, points[points.length - 1].time);
      }
      const windowSecs = displayWindow.get();
      const chartWidth =
        canvasWidth.get() - padding.left - padding.right;
      if (windowSecs <= 0 || chartWidth <= 0) return -1;
      const startTime = timestamp.get() - windowSecs;
      const heldX =
        padding.left + ((held - startTime) / windowSecs) * chartWidth;
      // Scrolled out of view: hide the crosshair but keep the latch, so panning
      // or zooming back brings the same reading home.
      return heldX < padding.left || heldX > padding.left + chartWidth
        ? -1
        : heldX;
    }
    const x = scrubPointerX.get();
    if (!clampsToLatestPoint || x < 0) {
      return x;
    }
    const latestX = computeLatestPointX(
      data.get(),
      padding,
      canvasWidth.get(),
      timestamp.get(),
      displayWindow.get(),
    );
    return latestX < 0 ? -1 : Math.min(x, latestX);
  });
  // Preserve the gesture while hiding an unavailable selection. It can become
  // visible again without another touch when data or the viewport moves back.
  const scrubActive = useDerivedValue(() => {
    // A latched crosshair is active without a finger, and only while its held
    // time is on screen.
    if (!scrubGestureActive.get()) return canHold && scrubX.get() >= 0;
    return (
      !shouldClampToLatestPoint ||
      isCandleMode ||
      hasScrubAction ||
      scrubX.get() >= 0
    );
  });

  // Monospace advance width, measured once per render (not per scrub frame) so
  // the tooltip layout worklet can size text by character count instead of a
  // per-frame Skia measureText.
  const monoCharWidth = font.measureText("0").width;
  // A candle keeps its four prices while the finger crosses it.
  const tooltipWidths = useRef(makeLabelWidthCache());
  const {
    data: lineSV,
    timestamp: nowSV,
    displayWindow: windowSV,
    displayMin: minSV,
    displayMax: maxSV,
    canvasWidth: widthSV,
    canvasHeight: heightSV,
    isLog: isLogScale,
  } = engineWhen(enabled, engine);

  // Everything the finger's X decides, worked out in one go. A derived value split
  // into its fields, rather than a reaction that writes them: Reanimated then knows
  // that the label comes after them and draws it in the same frame as the line.
  const snapshot = useDerivedValue((): CrosshairSnapshot => {
    if (!scrubActive.get()) return IDLE_SNAPSHOT;
    const x = scrubX.get();
    const canvasWidth = widthSV.get();
    const canvasHeight = heightSV.get();
    const time = computeScrubTime(
      true,
      x,
      padding,
      canvasWidth,
      nowSV.get(),
      windowSV.get(),
    );
    const candle =
      isCandleMode && candlesSV && time >= 0
        ? pickCandleAtTime(
            candlesSV.get(),
            liveCandleSV?.get() ?? null,
            time,
            candleWidthSecs,
          )
        : null;
    const lineData = lineSV.get();
    const candidateGap =
      time >= 0 && (!isCandleMode || !candle)
        ? pickCandleGapAtTime(chartGaps, time)
        : null;
    const gap =
      candidateGap &&
      !isCandleMode &&
      lineGapContainsData(lineData, candidateGap)
        ? null
        : candidateGap;
    const gapBridged = gap
      ? gap.kind === "no-trades"
        ? bridgeNoTrades
        : gap.kind === "unavailable"
          ? bridgeUnavailable
          : bridgeUnknown
      : false;
    const gapValue =
      gap && gapBridged
        ? isCandleMode && candlesSV
          ? previousCandleCloseAtTime(
              candlesSV.get(),
              liveCandleSV?.get() ?? null,
              time,
            )
          : previousLineValueAtTime(lineData, gap.from)
        : null;
    const value =
      time < 0
        ? null
        : isCandleMode
          ? (candle?.close ?? gapValue)
          : gap
            ? gapValue
            : interpolateAtTime(lineData, time);
    const dotY = computeScrubDotY(
      value,
      minSV.get(),
      maxSV.get(),
      canvasHeight,
      padding.top,
      padding.bottom,
      isLogScale,
    );
    const readings =
      readoutsSV && value !== null && !gap
        ? indicatorReadings(readoutsSV.get(), time)
        : NO_READINGS;
    const rows = tooltipShowValue ? indicatorTooltipRows(readings, formatValue) : NO_ROWS;
    const layout = isCandleMode
      ? computeCandleTooltipLayout(
          true,
          x,
          candle,
          time,
          padding,
          canvasWidth,
          formatValue,
          formatTime,
          font,
          monoCharWidth,
          gap,
          gapValue,
          rows,
          tooltipWidths.current,
        )
      : gap
        ? computeLineGapTooltipLayout(
            true,
            x,
            gap,
            time,
            padding,
            canvasWidth,
            formatTime,
            font,
            monoCharWidth,
            tooltipPlacement,
            tooltipShowValue,
            tooltipShowTime,
            canvasHeight,
            tooltipMargin,
            dotY,
          )
        : deriveCrosshairTooltipSingle(
            true,
            x,
            time,
            value,
            padding,
            canvasWidth,
            formatValue,
            formatTime,
            font,
            monoCharWidth,
            tooltipPlacement,
            tooltipShowValue,
            tooltipShowTime,
            canvasHeight,
            tooltipMargin,
            dotY,
            rows,
          );
    return {
      x,
      time,
      candle,
      gap,
      value,
      opacity: computeCrosshairOpacity(true, x, canvasWidth, padding.right),
      dotY: inPlotY(dotY, padding.top, canvasHeight, padding.bottom),
      layout,
      indicators: scrubIndicatorValues(readings),
    };
  });
  const {
    time: scrubTime,
    candle: scrubCandle,
    gap: scrubGap,
    value: scrubValue,
    opacity: crosshairOpacity,
    dotY: scrubDotY,
    layout: tooltipLayout,
    indicators: scrubIndicators,
  } = useFields(snapshot, SNAPSHOT_FIELDS, IDLE_SNAPSHOT);

  const scrubMarkers = useScrubMarkers(
    markerOptions, scrubActive, scrubTime, engine.timestamp, engine.displayWindow,
    engine.canvasWidth, padding.left + padding.right,
    isCandleMode, scrubCandle, candleWidthSecs, scrubGap,
  );
  // Cache marker details on JS so ordinary scrub frames only bridge the scalar
  // point. A new selection / marker input carries a fresh payload once.
  const jsScrubMarkers = useRef<Marker[]>([]);

  // ── Scrub-action lock derivations ──────────────────────────────────────────
  const {
    timestamp: lockNow,
    displayWindow: lockWindow,
    displayMin: lockMin,
    displayMax: lockMax,
    canvasWidth: lockCanvasWidth,
    canvasHeight: lockCanvasHeight,
    isLog: lockIsLog,
  } = engineWhen(hasScrubAction, engine);
  // The lock price, projected coordinates, candle and both badges are one
  // coherent reticle snapshot, like the live crosshair's.
  /* istanbul ignore next -- worklet (locked branch only runs on the UI thread) */
  const lockSnapshot = useDerivedValue((): LockSnapshot => {
    const active = lockActive.get();
    const rawPrice = lockPriceValue.get();
    if (!active && rawPrice === null) return IDLE_LOCK;
    const x = lockX.get();
    const canvasWidth = lockCanvasWidth.get();
    const canvasHeight = lockCanvasHeight.get();
    const price =
      active && rawPrice !== null ? snapPrice(rawPrice, snapIncrement) : null;
    let y = -1;
    if (rawPrice !== null && canvasHeight - padding.top - padding.bottom > 0) {
      y = clampPlotY(
        computeScrubDotY(
          rawPrice,
          lockMin.get(),
          lockMax.get(),
          canvasHeight,
          padding.top,
          padding.bottom,
          lockIsLog,
        ),
        padding.top,
        canvasHeight,
        padding.bottom,
      );
    }
    const time = computeScrubTime(
      active,
      x,
      padding,
      canvasWidth,
      lockNow.get(),
      lockWindow.get(),
    );
    const candle =
      isCandleMode && candlesSV && active && time >= 0
        ? pickCandleAtTime(
            candlesSV.get(),
            liveCandleSV?.get() ?? null,
            time,
            candleWidthSecs,
          )
        : null;
    const badge =
      price === null
        ? HIDDEN_ACTION_BADGE
        : computeActionBadgeLayout(
            active,
            y,
            actionShowText ? formatValue(price) : "",
            actionIcon,
            canvasWidth,
            canvasWidth - padding.right,
            font,
            badgeMetrics.marginEdge,
            badgeMetrics.padX,
            badgeMetrics.padY,
          );
    const timeLayout =
      !hasTimeBadge || !active || time < 0
        ? HIDDEN_TIME_BADGE
        : computeTimeBadgeLayout(
            active,
            x,
            formatTime(time),
            canvasWidth,
            canvasHeight - padding.bottom + belowPlot + X_AXIS_LABEL_OFFSET_Y,
            font,
            badgeMetrics.padX,
            badgeMetrics.padY,
            badgeMetrics.marginEdge,
          );
    return { price, y, time, candle, badge, timeLayout };
  });
  const {
    price: lockPrice,
    y: lockY,
    time: lockTime,
    candle: lockCandle,
    badge: actionBadge,
    timeLayout: timeBadge,
  } = useFields(lockSnapshot, LOCK_FIELDS, IDLE_LOCK);
  const hitTestActionBadge = useCallback((x: number, y: number): boolean => {
    "worklet";
    if (!enabled || !hasScrubAction || !lockActive.get()) return false;
    const rect = actionBadge.get();
    return rect.visible && pointInRect(x, y, rect, ACTION_HIT_SLOP);
  }, [enabled, hasScrubAction, lockActive, actionBadge]);

  /* istanbul ignore next -- invoked only via scheduleOnRN from UI-thread gesture */
  const handleScrubAction = useLatestCallback((
    price: number,
    time: number,
    x: number,
    y: number,
    candleJson: string | null,
  ) => {
    const candle: CandlePoint | undefined = candleJson
      ? (JSON.parse(candleJson) as CandlePoint)
      : undefined;
    onScrubAction?.({ price, time, x, y, candle });
  });

  /* istanbul ignore next -- invoked only via scheduleOnRN from UI-thread gesture */
  const handleScrub = useLatestCallback((
    x: number,
    y: number,
    time: number,
    value: number,
    candleJson: string | null,
    gapJson: string | null,
    markerUpdate: Marker[] | undefined,
    indicators: ScrubIndicator[] | undefined,
  ) => {
    const candle: CandlePoint | undefined = candleJson
      ? (JSON.parse(candleJson) as CandlePoint)
      : undefined;
    const gap: CandleGap | undefined = gapJson
      ? (JSON.parse(gapJson) as CandleGap)
      : undefined;
    if (markerUpdate !== undefined) jsScrubMarkers.current = markerUpdate;
    onScrub?.({
      time, value, x, y, candle, gap,
      ...(markerOptions ? { markers: jsScrubMarkers.current } : {}),
      ...(indicators ? { indicators } : {}),
    });
  });

  const handleScrubCandleChange = useLatestCallback((candleJson: string | null) => {
    onScrubCandleChange?.(
      candleJson ? (JSON.parse(candleJson) as CandlePoint) : null,
    );
  });

  /* istanbul ignore next */
  const handleScrubEnd = useLatestCallback(() => {
    onScrub?.(null);
  });

  /* istanbul ignore next */
  const handleGestureStart = useLatestCallback(() => {
    onGestureStart?.();
  });

  /* istanbul ignore next */
  const handleGestureEnd = useLatestCallback(() => {
    onGestureEnd?.();
  });

  const hasOnScrub = onScrub != null;
  // A shared scrub also ends on charts that had no gesture, so it is reported from
  // the crosshair leaving the screen, not from the finger lifting.
  const gestureEndsScrub = hasOnScrub && sharedTime === undefined;
  const hasOnGestureStart = onGestureStart != null;
  const hasOnGestureEnd = onGestureEnd != null;
  const {
    canvasWidth: reportWidth,
    canvasHeight: reportHeight,
    displayMin: reportMin,
    displayMax: reportMax,
    isLog: reportIsLog,
  } = engineWhen(hasOnScrub, engine);
  // Left out where nobody listens, so a moving finger doesn't run the report.
  const reported = hasOnScrub ? snapshot : null;

  useAnimatedReaction(
    () => {
      "worklet";
      if (!reported) return "__idle__";
      if (!scrubGestureActive.get() && !(canHold && latchedTime.get() >= 0))
        return "__inactive__";
      if (!scrubActive.get()) return "__unavailable__";
      const { time, value: val, x, candle, gap, indicators } = reported.get();
      if (val === null || time < 0) return "__pending__";
      const chartW = reportWidth.get() - padding.left - padding.right;
      if (chartW <= 0) return "__pending__";
      const dotY = computeScrubDotY(
        val,
        reportMin.get(),
        reportMax.get(),
        reportHeight.get(),
        padding.top,
        padding.bottom,
        reportIsLog,
      );
      const candleJson = candle ? JSON.stringify(candle) : null;
      const gapJson = gap ? JSON.stringify(gap) : null;
      return {
        point: JSON.stringify([
          time, val, x, dotY, candleJson, gapJson,
          ...(readoutsSV ? [indicators] : []),
        ]),
        markers: markerOptions ? scrubMarkers.get() : undefined,
      };
    },
    (curr, prev) => {
      "worklet";
      if (!hasOnScrub) return;
      if (typeof curr === "string") {
        // Clear unavailable buffered selections and opt-in gap readouts once.
        if (
          (curr === "__unavailable__" || sharedTime || (markerOptions && curr === "__pending__")) &&
          prev && typeof prev === "object"
        ) {
          scheduleOnRN(handleScrubEnd);
        }
        return;
      }
      const previous = typeof prev === "object" ? prev : null;
      const markersChanged = curr.markers !== previous?.markers;
      if (curr.point === previous?.point && !markersChanged) return;
      const row = JSON.parse(curr.point) as [
        number,
        number,
        number,
        number,
        string | null,
        string | null,
        ScrubIndicator[] | undefined,
      ];
      scheduleOnRN(handleScrub, row[2], row[3], row[0], row[1], row[4], row[5],
        markersChanged ? curr.markers : undefined, row[6]);
    },
  );

  const hasOnScrubCandleChange = onScrubCandleChange != null;
  const watchedCandle = hasOnScrubCandleChange && isCandleMode ? scrubCandle : null;

  // Keyed on the candle's bucket time rather than the candle itself, so the
  // forming candle's ticks don't re-fire it: one bridge crossing per candle.
  useAnimatedReaction(
    () => {
      "worklet";
      if (!watchedCandle || !scrubActive.get()) return null;
      return watchedCandle.get()?.time ?? null;
    },
    (curr, prev) => {
      "worklet";
      if (!hasOnScrubCandleChange || curr === prev) return;
      const candle = curr === null ? null : scrubCandle.get();
      scheduleOnRN(
        handleScrubCandleChange,
        candle ? JSON.stringify(candle) : null,
      );
    },
  );

  // In scrub-action mode the live scrub / lock-adjust requires a deliberate
  // press-hold: a quick tap (even a sloppy one that travels a few px) places or
  // acts on the reticle, and must never flash the crosshair. The press-hold is
  // what gates activation — and because movement during the hold *fails* the pan
  // (RNGH), a tap can't trip the scrub by moving. Honor an explicit
  // `scrub.panGestureDelay`, else default to the hold. Outside scrub-action the
  // pan keeps its normal (no-hold) activation unless a delay was set.
  const longPressMs =
    hasScrubAction && panGestureDelay <= 0
      ? SCRUB_ACTION_PRESS_HOLD_MS
      : panGestureDelay;

  const {
    canvasWidth: canvasWidthSV,
    canvasHeight: canvasHeightSV,
    displayMin: displayMinSV,
    displayMax: displayMaxSV,
    isLog,
    timestamp: timestampSV,
    displayWindow: displayWindowSV,
    data: dataSV,
  } = engine;
  const { gesture, tapGesture } = useMemo(() => {
    // `scrub.snapToCandles`: quantize the scrub X to the hovered candle's center
    // before it enters `scrubX`, so the crosshair — and everything derived from
    // it (time, tooltip, dim edge) — jumps candle-to-candle instead of gliding.
    // Line mode and gaps between candles pass the raw X through.
    /* istanbul ignore next -- worklet, called only from UI-thread gesture handlers */
    const snapCandleX = (x: number): number => {
      "worklet";
      if (!snapToCandles || !isCandleMode || !candlesSV) return x;
      return snapScrubXToCandleCenter(
        x,
        candlesSV.get(),
        liveCandleSV?.get() ?? null,
        candleWidthSecs,
        padding,
        canvasWidthSV.get(),
        timestampSV.get(),
        displayWindowSV.get(),
        chartGaps,
      );
    };

    // A relative crosshair is detached from the finger, so it stays in the plot
    // even without `clampToPlot`.
    const clampScrubX = clampPlainScrubToPlot || relativeTracking;

    // Relative tracking: a crosshair already held stays where it is; otherwise
    // it appears under the finger.
    /* istanbul ignore next -- worklet, called only from UI-thread gesture handlers */
    const startTracking = (e: { x: number; y: number }): number => {
      "worklet";
      const heldX = latch && latchedTime.get() >= 0 ? scrubX.get() : -1;
      const x =
        heldX >= 0
          ? heldX
          : clampPlotX(e.x, padding.left, canvasWidthSV.get(), padding.right);
      trackedX.set(x);
      lastTouchX.set(e.x);
      lastTouchY.set(e.y);
      if (hasFreeCrosshair && (heldX < 0 || scrubPointerY.get() < 0)) {
        scrubPointerY.set(
          clampPlotY(e.y, padding.top, canvasHeightSV.get(), padding.bottom),
        );
      }
      return x;
    };

    // Step the crosshair by the finger's movement since the last event. Steps
    // add to the clamped position, so overshooting an edge leaves no debt.
    /* istanbul ignore next -- worklet, called only from UI-thread gesture handlers */
    const stepTracking = (e: { x: number; y: number }): number => {
      "worklet";
      let from = trackedX.get();
      if (clampsToLatestPoint) {
        const latestX = computeLatestPointX(
          dataSV.get(),
          padding,
          canvasWidthSV.get(),
          timestampSV.get(),
          displayWindowSV.get(),
        );
        if (latestX >= 0) from = Math.min(from, latestX);
      }
      const x = clampPlotX(
        from + e.x - lastTouchX.get(),
        padding.left,
        canvasWidthSV.get(),
        padding.right,
      );
      trackedX.set(x);
      if (hasFreeCrosshair) {
        scrubPointerY.set(
          clampPlotY(
            scrubPointerY.get() + e.y - lastTouchY.get(),
            padding.top,
            canvasHeightSV.get(),
            padding.bottom,
          ),
        );
      }
      lastTouchX.set(e.x);
      lastTouchY.set(e.y);
      return x;
    };

    // `scrub.sharedTime`: hand the finger's time to the other charts now. Waiting for
    // this chart's crosshair to work it out would leave them frames behind.
    /* istanbul ignore next -- worklet, called only from UI-thread gesture handlers */
    const shareTime = () => {
      "worklet";
      if (!sharedTime || !scrubGestureActive.get()) return;
      let x = scrubPointerX.get();
      if (clampsToLatestPoint) {
        const latestX = computeLatestPointX(
          dataSV.get(),
          padding,
          canvasWidthSV.get(),
          timestampSV.get(),
          displayWindowSV.get(),
        );
        if (latestX < 0) return;
        x = Math.min(x, latestX);
      }
      const time = computeScrubTime(
        true, x, padding, canvasWidthSV.get(), timestampSV.get(), displayWindowSV.get(),
      );
      if (time < 0) return;
      const shared = toRealTime(closedHours, time);
      publishedTime.set(shared);
      sharedTime.set(shared);
    };

    let gesture = Gesture.Pan()
      .maxPointers(1)
      .shouldCancelWhenOutside(false)
      .onTouchesDown(
        /* istanbul ignore next */ (e) => {
          "worklet";
          // Overlay drags decide ownership at touch-down. Preserve that point
          // even without a hold: the finger can enter a grabRange before the
          // scrub reaches its horizontal activation threshold.
          const touch = e.changedTouches[0];
          if (touch) {
            downX.set(touch.x);
            downY.set(touch.y);
          }
          delayedPanTouchDown(
            longPressMs,
            e,
            fingerDown,
            downX,
            downY,
            downAtMs,
            holdBroken,
          );
        },
      )
      // Stationary hold: drift beyond the slop while the long-press is still
      // pending fails the pan, so a drag can never mature into a scrub.
      .onTouchesMove(
        /* istanbul ignore next */ (e, manager) => {
          "worklet";
          delayedPanTouchMove(
            longPressMs,
            e,
            manager,
            panActivated,
            downX,
            downY,
            holdBroken,
          );
        },
      )
      .onTouchesUp(
        /* istanbul ignore next */ (e, manager) => {
          "worklet";
          delayedPanTouchUp(longPressMs, e, manager, fingerDown, panActivated);
        },
      )
      .onTouchesCancelled(
        /* istanbul ignore next */ () => {
          "worklet";
          delayedPanTouchCancelled(longPressMs, fingerDown);
        },
      )
      // Start scrubbing on ACTIVE (onStart), not on touch-down (onBegin):
      // `activateAfterLongPress` only delays activation, so onBegin still fires
      // immediately — using it would scrub instantly and ignore panGestureDelay,
      // and leave scrubActive stuck for taps that never reach the long-press.
      .onStart(
        /* istanbul ignore next */ (e) => {
          "worklet";
          if (axisScaleActive?.get() || drawingGrab?.get() || panelGrabbed?.get()) return;
          if (
            !shouldStartDelayedPan(
              longPressMs,
              fingerDown,
              panActivated,
              downAtMs,
              holdBroken,
              scrollActiveSV,
            )
          )
            return;
          if (!enabled) return;
          // Scrub-action: once a reticle is placed, drag adjusts it (2D — the Y is
          // the price). The ephemeral live-scrub never engages, so scrubActive
          // stays false and the live crosshair hides itself.
          if (hasScrubAction && lockActive.get()) {
            lockX.set(
              clampPlotX(
                e.x,
                padding.left,
                canvasWidthSV.get(),
                padding.right,
              ),
            );
            // Freeze the chosen price (value at the pointer Y); the line's Y is
            // re-derived from it so the level stays put in PRICE as the axis rescales.
            {
              const p = computeValueAtY(
                e.y,
                displayMinSV.get(),
                displayMaxSV.get(),
                canvasHeightSV.get(),
                padding.top,
                padding.bottom,
                isLog,
              );
              if (p !== null) lockPriceValue.set(p);
            }
            return;
          }
          // Defer to a marker / pressable badge under the finger: don't start a
          // live scrub (or drop a crosshair) where the press is routed to an
          // overlay tap. The gesture latch is only set here, so bailing in `onStart`
          // also keeps a follow-on drag from showing a crosshair — no `onUpdate`
          // guard needed. (Plain-scrub counterpart of the scrub-action tap defer.)
          if (
            deferTapHit !== undefined &&
            deferTapHit(downX.get(), downY.get())
          )
            return;
          let x = e.x;
          if (relativeTracking) {
            x = startTracking(e);
          } else if (hasFreeCrosshair) {
            scrubPointerY.set(
              clampPlotY(e.y, padding.top, canvasHeightSV.get(), padding.bottom),
            );
          }
          startPlainScrub(
            snapCandleX(x),
            padding,
            canvasWidthSV.get(),
            clampScrubX,
            scrubPointerX,
            scrubGestureActive,
            gestureStarted,
          );
          shareTime();
          if (hasOnGestureStart) scheduleOnRN(handleGestureStart);
        },
      )
      .onUpdate(
        /* istanbul ignore next */ (e) => {
          "worklet";
          if (axisScaleActive?.get() || drawingGrab?.get() || panelGrabbed?.get()) return;
          if (!enabled) return;
          if (hasScrubAction && lockActive.get()) {
            lockX.set(
              clampPlotX(
                e.x,
                padding.left,
                canvasWidthSV.get(),
                padding.right,
              ),
            );
            // Freeze the chosen price (value at the pointer Y); the line's Y is
            // re-derived from it so the level stays put in PRICE as the axis rescales.
            {
              const p = computeValueAtY(
                e.y,
                displayMinSV.get(),
                displayMaxSV.get(),
                canvasHeightSV.get(),
                padding.top,
                padding.bottom,
                isLog,
              );
              if (p !== null) lockPriceValue.set(p);
            }
            return;
          }
          let x = e.x;
          if (relativeTracking) {
            // `onStart` bailed, so there is nothing to step.
            if (!scrubGestureActive.get()) return;
            x = stepTracking(e);
          } else if (hasFreeCrosshair && scrubGestureActive.get()) {
            scrubPointerY.set(
              clampPlotY(e.y, padding.top, canvasHeightSV.get(), padding.bottom),
            );
          }
          updatePlainScrub(
            snapCandleX(x),
            padding,
            canvasWidthSV.get(),
            clampScrubX,
            scrubPointerX,
            scrubGestureActive,
          );
          shareTime();
        },
      )
      .onFinalize(
        /* istanbul ignore next */ () => {
          "worklet";
          resetDelayedPanGuard(fingerDown, panActivated, holdBroken);
          // Latch: freeze the reading at the time under the finger and leave the
          // crosshair, its free-crosshair Y and the selection on screen. The
          // held time is what persists, so the crosshair stays with its candle
          // while the chart scrolls on. A tap clears it (`handleLatchTap`).
          // A lift with no selection on screen has nothing to hold, so it ends
          // like an ordinary scrub. Past the plot edge the edge is held: a time
          // beyond the window would hide now and surface later on its own.
          if (latch && scrubGestureActive.get() && scrubActive.get()) {
            const held = computeScrubTime(
              true,
              clampPlotX(
                scrubX.get(),
                padding.left,
                canvasWidthSV.get(),
                padding.right,
              ),
              padding,
              canvasWidthSV.get(),
              timestampSV.get(),
              displayWindowSV.get(),
            );
            if (held >= 0) {
              latchedTime.set(held);
              scrubGestureActive.set(false);
              if (gestureStarted.get()) {
                gestureStarted.set(false);
                if (hasOnGestureEnd) scheduleOnRN(handleGestureEnd);
              }
              return;
            }
          }
          // Nothing was held, so an earlier latch must not come back either.
          if (scrubGestureActive.get()) latchedTime.set(-1);
          // A lock-adjust drag leaves the reticle in place. End the gesture even
          // when its visible selection is hidden outside the recorded window.
          scrubPointerY.set(-1);
          if (scrubGestureActive.get()) {
            scrubGestureActive.set(false);
            if (gestureEndsScrub) scheduleOnRN(handleScrubEnd);
          }
          if (gestureStarted.get()) {
            gestureStarted.set(false);
            if (hasOnGestureEnd) scheduleOnRN(handleGestureEnd);
          }
        },
      );

    // Passing zero-valued activation modifiers lets RNGH's iOS pan recognizer
    // activate before the axis constraints classify the drag. Only configure a
    // hold when one is requested, and reserve minDistance(0) for scrub-action's
    // deliberate press-hold interaction.
    if (longPressMs > 0) {
      gesture = gesture.activateAfterLongPress(longPressMs);
    }

    if (hasScrubAction) {
      gesture = gesture.minDistance(0);
    } else {
      // Lock mode needs free vertical drag (Y = price), so the failOffsetY clamp —
      // which would kill a vertical adjust — is applied only outside scrub-action.
      gesture = gesture
        .activeOffsetX([-SCRUB_ACTIVATE_X_PX, SCRUB_ACTIVATE_X_PX])
        .failOffsetY([-SCRUB_FAIL_Y_PX, SCRUB_FAIL_Y_PX]);
    }

    // Restrict recognition by touch-down position. This rejects before ACTIVE,
    // leaving outside starts to competing/parent gestures. Once accepted,
    // `shouldCancelWhenOutside(false)` keeps tracking beyond these bounds.
    const scrubHitSlop = resolveScrubHitSlop(
      padding,
      clampPlainScrubToPlot,
      scrubBottomExclude,
    );
    if (scrubHitSlop) gesture = gesture.hitSlop(scrubHitSlop);

    // Tap: place/move the reticle, press the action badge, or dismiss the lock.
    // Composed ahead of the pan by the controller, so a tap is never swallowed.
    // Built only in scrub-action mode (the plain-scrub path never constructs a Tap).
    /* istanbul ignore next -- gesture worklet runs on the UI thread, not in Jest */
    const handleActionTap = (e: { x: number; y: number }, success: boolean) => {
      "worklet";
      if (!enabled || !hasScrubAction || !success) return;
      if (lockActive.get()) {
        // 1. Action-badge press → fire onScrubAction with the chosen price.
        if (hitTestActionBadge(e.x, e.y)) {
          const price = lockPrice.get();
          if (price !== null) {
            let candleJson: string | null = null;
            if (isCandleMode) {
              const c = lockCandle.get();
              if (c) candleJson = JSON.stringify(c);
            }
            if (hasOnScrubAction)
              scheduleOnRN(
                handleScrubAction,
                price,
                lockTime.get(),
                lockX.get(),
                lockY.get(),
                candleJson,
              );
            // Clear the reticle once the action fires, so no crosshair lingers after
            // the order is placed via the badge.
            if (dismissOnAction) lockActive.set(false);
          }
          return;
        }
        // 2. Dismiss: tap the reticle itself, or any empty tap when configured.
        const onReticle =
          Math.abs(e.x - lockX.get()) <= RETICLE_HIT &&
          Math.abs(e.y - lockY.get()) <= RETICLE_HIT;
        if (onReticle || dismissOnTapOutside) {
          lockActive.set(false);
          return;
        }
      }
      // 2.5. Defer to a marker / reference-line badge under the tap: when one
      //      coexists, the tap fires both this handler and that overlay's tap
      //      (Simultaneous) — yield so it acts instead of dropping a reticle on top.
      if (deferTapHit !== undefined && deferTapHit(e.x, e.y)) return;
      // 3. Place / move the reticle. Clear any in-progress live-scrub so its
      //    crosshair never shows behind the placed reticle.
      scrubGestureActive.set(false);
      lockX.set(
        clampPlotX(e.x, padding.left, canvasWidthSV.get(), padding.right),
      );
      // Freeze the chosen price at the tap Y; the line's Y derives from it (see
      // `lockY`). No-op until the canvas is laid out (price === null).
      const placedPrice = computeValueAtY(
        e.y,
        displayMinSV.get(),
        displayMaxSV.get(),
        canvasHeightSV.get(),
        padding.top,
        padding.bottom,
        isLog,
      );
      if (placedPrice === null) return;
      lockPriceValue.set(placedPrice);
      lockActive.set(true);
    };

    // Latch: a tap clears the held crosshair. Nothing else is placed on tap, so
    // a tap with none held is a no-op and falls through to the chart.
    /* istanbul ignore next -- gesture worklet runs on the UI thread, not in Jest */
    const handleLatchTap = (_e: { x: number; y: number }, success: boolean) => {
      "worklet";
      if (!enabled || !success || latchedTime.get() < 0) return;
      latchedTime.set(-1);
      sharedTime?.set(null);
      scrubPointerX.set(-1);
      scrubPointerY.set(-1);
      if (gestureEndsScrub) scheduleOnRN(handleScrubEnd);
    };

    let tapGesture = (() => {
      if (hasScrubAction) {
        return Gesture.Tap()
          .maxDuration(250)
          .maxDistance(SCRUB_ACTION_TAP_SLOP)
          .onEnd(handleActionTap);
      }
      if (latch) {
        return Gesture.Tap()
          .maxDuration(250)
          .maxDistance(SCRUB_ACTION_TAP_SLOP)
          .onEnd(handleLatchTap);
      }
      return undefined;
    })();
    // Keep the bottom axis scroll-only. Do not apply horizontal plot bounds here:
    // the action badge is intentionally tappable in the right gutter.
    const tapHitSlop = resolveScrubHitSlop(padding, false, scrubBottomExclude);
    if (tapGesture && tapHitSlop) tapGesture = tapGesture.hitSlop(tapHitSlop);
    return { gesture, tapGesture };
  }, [
    axisScaleActive,
    candleWidthSecs,
    candlesSV,
    canvasHeightSV,
    canvasWidthSV,
    chartGaps,
    closedHours,
    clampPlainScrubToPlot,
    clampsToLatestPoint,
    dataSV,
    deferTapHit,
    dismissOnAction,
    dismissOnTapOutside,
    displayMaxSV,
    displayMinSV,
    isLog,
    displayWindowSV,
    downAtMs,
    downX,
    downY,
    drawingGrab,
    enabled,
    fingerDown,
    gestureEndsScrub,
    gestureStarted,
    handleGestureEnd,
    handleGestureStart,
    handleScrubAction,
    handleScrubEnd,
    hasFreeCrosshair,
    hasOnGestureEnd,
    hasOnGestureStart,
    hasOnScrubAction,
    hasScrubAction,
    hitTestActionBadge,
    holdBroken,
    isCandleMode,
    lastTouchX,
    lastTouchY,
    latch,
    latchedTime,
    liveCandleSV,
    lockActive,
    lockCandle,
    lockPrice,
    lockPriceValue,
    lockTime,
    lockX,
    lockY,
    longPressMs,
    padding,
    panActivated,
    panelGrabbed,
    publishedTime,
    relativeTracking,
    scrollActiveSV,
    scrubGestureActive,
    scrubActive,
    scrubBottomExclude,
    scrubPointerX,
    scrubPointerY,
    scrubX,
    sharedTime,
    snapToCandles,
    timestampSV,
    trackedX,
  ]);

  // Turning scrub off (or latching off) must not leave a crosshair no gesture
  // can reach any more, nor a consumer showing a reading that is gone.
  const releaseLatch = useCallback(() => {
    "worklet";
    if (latchedTime.get() < 0) return;
    latchedTime.set(-1);
    scrubPointerX.set(-1);
    scrubPointerY.set(-1);
    if (gestureEndsScrub) scheduleOnRN(handleScrubEnd);
  }, [handleScrubEnd, gestureEndsScrub, latchedTime, scrubPointerX, scrubPointerY]);
  const isHolding = enabled && canHold;
  const wasHolding = useRef(isHolding);
  useEffect(() => {
    if (wasHolding.current && !isHolding) scheduleOnUI(releaseLatch);
    wasHolding.current = isHolding;
  }, [isHolding, releaseLatch]);

  return {
    scrubMarkers,
    scrubX,
    scrubActive,
    scrubGestureActive,
    latchedTime,
    publishedTime,
    scrubTime,
    scrubValue,
    scrubCandle,
    scrubGap,
    crosshairOpacity,
    tooltipLayout,
    scrubDotY,
    tooltipLineTop,
    gesture,
    lockActive,
    lockX,
    lockY,
    lockPrice,
    lockTime,
    scrubIndicators,
    actionBadge,
    hitTestActionBadge,
    timeBadge,
    tapGesture,
    freeY: hasFreeCrosshair ? scrubPointerY : undefined,
  };
}
