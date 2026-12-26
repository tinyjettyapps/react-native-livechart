import type { SkPath } from "@shopify/react-native-skia";
import { useCallback, useEffect } from "react";
import {
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import { CANDLE_METRICS_DEFAULTS, MS_PER_FRAME_60FPS } from "../constants";
import type { ChartEngineLayout, SingleEngineState } from "../core/useLiveChartEngine";
import { buildCandleBodyPath } from "../draw/candleBodyPath";
import { buildCandleGeometry, type CandleWick } from "../draw/candle";
import { buildVolumeGeometry, maxWithLiveVolume } from "../draw/volume";
import type { ChartPadding } from "../draw/line";
import { lerp } from "../math/lerp";
import type { CandleMetrics, CandlePoint } from "../types";
import { useVolumeRange } from "./useVolumeRange";
import { usePathBuilder, type ReanimatedPathBuilder } from "./usePathBuilder";
import { useDemandFrameLoop } from "./useDemandFrameLoop";

const CANDLE_WIDTH_LERP_SPEED = 0.08;
const NO_CANDLES: CandlePoint[] = [];

/**
 * Bridges the `candleWidth` prop to the UI thread and eases the displayed
 * width toward it each frame. Must be called from the chart's OUTER component
 * (the controller), not from inside the Skia canvas: canvas children render
 * through Skia's own reconciler one commit behind the outer tree, so a width
 * bridged in there lands one frame after the engine's framing targets — a
 * timeframe switch then draws one frame of new data at the old width. See #176.
 */
export function useCandleWidthLerp(
  candleWidthSecs: number,
  /**
   * Per-frame lerp speed (0–1) for the candle-body width as it eases toward
   * `candleWidthSecs`. `1` snaps in one frame (no "fat → thin" slide on a
   * timeframe / bucket change); `undefined` uses {@link CANDLE_WIDTH_LERP_SPEED}.
   * Resolved from `transitions.candleLerpSpeed`. See #176.
   */
  candleLerpSpeed: number | undefined,
  /** Static charts run no loops: register without starting. */
  autostart: boolean,
  /** Only advance the displayed width while candle mode is active. */
  active: boolean,
  /** Runtime gate shared with the chart engine. */
  isFrameLoopActive?: SharedValue<boolean>,
  autoSleep = false,
): SharedValue<number> {
  const targetCandleWidth = useDerivedValue(() => candleWidthSecs);
  const displayCandleWidth = useSharedValue(candleWidthSecs);
  // `transitions.candleLerpSpeed` overrides the built-in speed (0–1, already
  // clamped by `resolveTransitions`); fall back to the default when unset.
  // Bridged through a derived value so the frame-callback worklet always reads
  // the current speed on the UI thread (mirrors `targetCandleWidth`).
  const widthLerpSpeed = useDerivedValue(
    () => candleLerpSpeed ?? CANDLE_WIDTH_LERP_SPEED,
  );

  const tickWidth = useCallback((dt: number) => {
    "worklet";
    if (!active || isFrameLoopActive?.get() === false) return false;
    const previous = displayCandleWidth.get();
    const target = targetCandleWidth.get();
    const next = lerp(
      displayCandleWidth.get(),
      target,
      widthLerpSpeed.get(),
      dt,
    );
    const settled = Math.abs(target - next) < 0.01 ? target : next;
    displayCandleWidth.set(settled);
    return previous !== settled;
  }, [active, isFrameLoopActive, displayCandleWidth, targetCandleWidth, widthLerpSpeed]);
  const prepareWidth = useCallback(() => {
    "worklet";
    return [targetCandleWidth.get(), widthLerpSpeed.get(), isFrameLoopActive?.get()];
  }, [targetCandleWidth, widthLerpSpeed, isFrameLoopActive]);
  useDemandFrameLoop(autoSleep && autostart && active, prepareWidth, tickWidth);
  const legacyActive = autostart && !autoSleep;
  const widthFrameCallback = useFrameCallback((frameInfo) => {
    "worklet";
    tickWidth(frameInfo.timeSincePreviousFrame ?? MS_PER_FRAME_60FPS);
  }, legacyActive);
  useEffect(() => {
    // `autostart` is an initial seed in Reanimated, not a reactive switch.
    widthFrameCallback.setActive(legacyActive);
  }, [legacyActive, widthFrameCallback]);

  return displayCandleWidth;
}

/** Finished candles as paths, one per color and part. */
interface CandleHistoryPaths {
  upBodies: SkPath;
  downBodies: SkPath;
  upWicks: SkPath;
  downWicks: SkPath;
}

/** One color's wicks, after whatever the builder already holds. */
function buildWickPath(
  builder: ReanimatedPathBuilder,
  wicks: CandleWick[],
  up: boolean,
): SkPath {
  "worklet";
  for (let i = 0; i < wicks.length; i++) {
    if (wicks[i].up !== up) continue;
    builder.moveTo(wicks[i].x, wicks[i].y1);
    builder.lineTo(wicks[i].x, wicks[i].y2);
  }
  return builder.detach();
}

/**
 * Candle paths (up/down bodies + up/down wicks).
 *
 * A price tick changes only the live candle, so finished candles are cached as
 * paths and rebuilt only when the data, viewport, or price range changes. Each
 * tick then adds one body and one wick to those paths, however many candles are
 * visible. A color the live candle doesn't use hands out the cached path itself.
 *
 * Each path comes from a reused `Skia.PathBuilder` finalized with `detach()`: a
 * fresh immutable `SkPath`, so Skia repaints without a per-curve ping-pong and
 * no mutable `SkPath` is retained across frames.
 */
export function useCandlePaths(
  engine: ChartEngineLayout,
  padding: ChartPadding,
  candles: SharedValue<CandlePoint[]>,
  liveCandle: SharedValue<CandlePoint | null>,
  /** Displayed bucket width from {@link useCandleWidthLerp} (outer component). */
  displayCandleWidth: SharedValue<number>,
  candleMetrics: CandleMetrics = CANDLE_METRICS_DEFAULTS,
) {
  // Capture only the values the geometry is built from. A worklet that captures
  // `engine` subscribes to every SharedValue in it, so each eased price or badge
  // update would rebuild identical candles.
  const {
    canvasWidth,
    canvasHeight,
    timestamp,
    displayWindow,
    displayMin,
    displayMax,
    isLog,
  } = engine;
  const upBodiesBuilder = usePathBuilder();
  const downBodiesBuilder = usePathBuilder();
  const upWicksBuilder = usePathBuilder();
  const downWicksBuilder = usePathBuilder();
  const { bodyRadius } = candleMetrics;

  const history = useDerivedValue<CandleHistoryPaths>(() => {
    const { bodies, wicks } = buildCandleGeometry(
      candles.get(),
      null,
      padding,
      canvasWidth.get(),
      canvasHeight.get(),
      timestamp.get() - displayWindow.get(),
      displayWindow.get(),
      displayMin.get(),
      displayMax.get(),
      displayCandleWidth.get(),
      candleMetrics,
      isLog,
    );
    return {
      upBodies: buildCandleBodyPath(upBodiesBuilder.get(), bodies, true, bodyRadius),
      downBodies: buildCandleBodyPath(downBodiesBuilder.get(), bodies, false, bodyRadius),
      upWicks: buildWickPath(upWicksBuilder.get(), wicks, true),
      downWicks: buildWickPath(downWicksBuilder.get(), wicks, false),
    };
  });

  const live = useDerivedValue(() =>
    buildCandleGeometry(
      NO_CANDLES,
      liveCandle.get(),
      padding,
      canvasWidth.get(),
      canvasHeight.get(),
      timestamp.get() - displayWindow.get(),
      displayWindow.get(),
      displayMin.get(),
      displayMax.get(),
      displayCandleWidth.get(),
      candleMetrics,
      isLog,
    ),
  );

  const upBodiesPath = useDerivedValue(() => {
    const { bodies } = live.get();
    const path = history.get().upBodies;
    if (!bodies.length || !bodies[0].up) return path;
    const builder = upBodiesBuilder.get();
    builder.addPath(path);
    return buildCandleBodyPath(builder, bodies, true, bodyRadius);
  });
  const downBodiesPath = useDerivedValue(() => {
    const { bodies } = live.get();
    const path = history.get().downBodies;
    if (!bodies.length || bodies[0].up) return path;
    const builder = downBodiesBuilder.get();
    builder.addPath(path);
    return buildCandleBodyPath(builder, bodies, false, bodyRadius);
  });
  const upWicksPath = useDerivedValue(() => {
    const { wicks } = live.get();
    const path = history.get().upWicks;
    if (!wicks.length || !wicks[0].up) return path;
    const builder = upWicksBuilder.get();
    builder.addPath(path);
    return buildWickPath(builder, wicks, true);
  });
  const downWicksPath = useDerivedValue(() => {
    const { wicks } = live.get();
    const path = history.get().downWicks;
    if (!wicks.length || wicks[0].up) return path;
    const builder = downWicksBuilder.get();
    builder.addPath(path);
    return buildWickPath(builder, wicks, false);
  });

  return { upBodiesPath, downBodiesPath, upWicksPath, downWicksPath } as const;
}

/**
 * Volume bars under the candles. They share the candle window + (lerped) candle
 * width, so each bar sits directly under its candle body. Finished bars are
 * cached like candles; they also rebuild when the live volume sets a new
 * visible maximum, which rescales every bar.
 */
export function useVolumePaths(
  engine: SingleEngineState,
  padding: ChartPadding,
  candles: SharedValue<CandlePoint[]>,
  liveCandle: SharedValue<CandlePoint | null>,
  displayCandleWidth: SharedValue<number>,
  candleMetrics: CandleMetrics,
  /** Reserved volume-band height (px). */
  bandHeight: number,
  /** Corner radius (px) of the volume bars. */
  radius: number,
) {
  const { canvasWidth, canvasHeight, timestamp, displayWindow } = engine;
  const upBarsBuilder = usePathBuilder();
  const downBarsBuilder = usePathBuilder();
  const range = useVolumeRange(
    candles,
    timestamp,
    displayWindow,
    displayCandleWidth,
    true,
  );
  const maxVolume = useDerivedValue(() =>
    maxWithLiveVolume(
      range.max.get(),
      liveCandle.get(),
      timestamp.get() - displayWindow.get(),
      timestamp.get(),
      displayCandleWidth.get(),
    ),
  );

  const history = useDerivedValue(() => {
    const { bars } = buildVolumeGeometry(
      candles.get(),
      null,
      padding,
      canvasWidth.get(),
      canvasHeight.get(),
      timestamp.get() - displayWindow.get(),
      displayWindow.get(),
      bandHeight,
      displayCandleWidth.get(),
      candleMetrics,
      { start: range.start.get(), end: range.end.get(), max: maxVolume.get() },
    );
    return {
      up: buildCandleBodyPath(upBarsBuilder.get(), bars, true, radius),
      down: buildCandleBodyPath(downBarsBuilder.get(), bars, false, radius),
    };
  });
  const live = useDerivedValue(
    () =>
      buildVolumeGeometry(
        NO_CANDLES,
        liveCandle.get(),
        padding,
        canvasWidth.get(),
        canvasHeight.get(),
        timestamp.get() - displayWindow.get(),
        displayWindow.get(),
        bandHeight,
        displayCandleWidth.get(),
        candleMetrics,
        { start: 0, end: 0, max: maxVolume.get() },
      ).bars,
  );

  const upBarsPath = useDerivedValue(() => {
    const bars = live.get();
    const path = history.get().up;
    if (!bars.length || !bars[0].up) return path;
    const builder = upBarsBuilder.get();
    builder.addPath(path);
    return buildCandleBodyPath(builder, bars, true, radius);
  });
  const downBarsPath = useDerivedValue(() => {
    const bars = live.get();
    const path = history.get().down;
    if (!bars.length || bars[0].up) return path;
    const builder = downBarsBuilder.get();
    builder.addPath(path);
    return buildCandleBodyPath(builder, bars, false, radius);
  });

  return { upBarsPath, downBarsPath } as const;
}
