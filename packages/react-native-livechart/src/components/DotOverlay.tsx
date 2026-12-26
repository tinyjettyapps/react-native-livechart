import { useEffect } from "react";
import { BlurMask, Circle, Group } from "@shopify/react-native-skia";
import {
  useAnimatedReaction,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import type {
  ResolvedDotGlowConfig,
  ResolvedDotRingConfig,
  ResolvedPulseConfig,
} from "../core/resolveConfig";
import type {
  CandlePoint,
  LiveChartPalette,
  LiveChartPoint,
} from "../types";
import { startUpdatePulse, useUpdatePulse, type UpdatePulse } from "./updatePulse";

const MIN_PULSE_RADIUS = 9;

/**
 * Advances on every visible display frame and parks while fully transparent.
 */
export function pulseClockTime(
  timestamp: number,
  interval: number,
  duration: number,
  maxRadius: number,
): number {
  "worklet";
  const cycleStart = Math.floor(timestamp / interval) * interval;
  const elapsed = timestamp - cycleStart;
  if (elapsed >= duration) return cycleStart + duration;

  const radiusTravel = maxRadius - MIN_PULSE_RADIUS;
  if (!(radiusTravel > 0) || !(duration > 0)) return cycleStart;
  return timestamp;
}

/** The chart's raw inputs behind the number the live dot is heading to. */
export interface LiveReading {
  value: SharedValue<number>;
  /** Set when the dot sits on the newest recorded point instead of `value`. */
  points?: SharedValue<LiveChartPoint[]>;
  /** Candle mode: its close wins over `value`. */
  liveCandle?: SharedValue<CandlePoint | null>;
}

/** Plays a pulse when the reading changes. Renders nothing. */
function PulseOnChange({
  reading: { value, points, liveCandle },
  pulse: { progress, startedAt },
  duration,
  interval,
  viewEnd,
  isFrameLoopActive,
}: {
  reading: LiveReading;
  pulse: UpdatePulse;
  duration: number;
  interval: number;
  /** Omitted when a parked dot still pulses. */
  viewEnd?: SharedValue<number | null>;
  isFrameLoopActive?: SharedValue<boolean>;
}) {
  useAnimatedReaction(
    () => {
      "worklet";
      const candle = liveCandle?.get();
      if (candle) return candle.close;
      if (!points) return value.get();
      const data = points.get();
      return data.length > 0 ? data[data.length - 1].value : null;
    },
    (next, previous) => {
      "worklet";
      // The first reading has nothing to be newer than.
      if (!Number.isFinite(previous) || !Number.isFinite(next)) return;
      if (next === previous) return;
      if (viewEnd?.get() != null || isFrameLoopActive?.get() === false) return;
      startUpdatePulse(progress, startedAt, duration, interval);
    },
  );
  return null;
}

/**
 * Live dot + expanding pulse ring. The dot is a color-filled circle of `radius`
 * with an optional contrasting outer `ring` (halo). Peak pulse size uses
 * `pulse.maxRadius` / `pulse.strokeWidth`; chart padding reserves the same outer
 * extent via `pulseRadialOutset` in `draw/line.ts` (see `resolveChartLayout`).
 */
export function DotOverlay({
  dotX,
  dotY,
  palette,
  pulse,
  glow = null,
  radius,
  ring,
  color,
  viewEnd,
  pulseWhileParked = false,
  isFrameLoopActive,
  reading,
}: {
  dotX: SharedValue<number>;
  dotY: SharedValue<number>;
  palette: LiveChartPalette;
  pulse: ResolvedPulseConfig | null;
  /** Optional soft static glow; unlike `pulse`, it starts no frame callback. */
  glow?: ResolvedDotGlowConfig | null;
  /** Radius of the color-filled dot in pixels. */
  radius: number;
  /** Outer halo ring, or `null` for a flat dot. */
  ring: ResolvedDotRingConfig | null;
  /** Dot (and pulse) fill color; falls back to the chart line color. */
  color: string | undefined;
  /**
   * Time-scroll right edge (`null` = following live). While scrolled back the
   * pulse is suppressed because a "live" heartbeat on a historical point is
   * misleading.
   */
  viewEnd?: SharedValue<number | null>;
  /**
   * Keep the heartbeat pulse while scrolled back. Set when the dot tracks the
   * true live point (`dot.trackWhileParked`), so the pulse marks an honest
   * live position; edge-pinned `followViewEdge` dots keep the suppression.
   */
  pulseWhileParked?: boolean;
  /** Runtime gate shared with the chart engine. */
  isFrameLoopActive?: SharedValue<boolean>;
  /** What `pulse.mode: "onUpdate"` watches. */
  reading?: LiveReading;
}) {
  const dotColor = color ?? palette.line;

  // Pulse clock: wall time, not `engine.timestamp` — a `nowOverride` freezes
  // the engine clock between data updates, which freezes the pulse with it.
  // Runs only while a continuous pulse is configured (resolvePulse returns null
  // when the chart is static, so a suspended chart burns no frames here).
  const onUpdate = pulse?.mode === "onUpdate";
  const continuous = onUpdate ? null : pulse;
  const updatePulse = useUpdatePulse();
  const updateProgress = updatePulse.progress;
  const pulseClockMs = useSharedValue(0);
  /* istanbul ignore next -- frame-callback worklet runs on the UI thread, not in Jest */
  const pulseClock = useFrameCallback((frame) => {
    if (!continuous || isFrameLoopActive?.get() === false) return;
    pulseClockMs.value = pulseClockTime(
      frame.timestamp,
      continuous.interval,
      continuous.duration,
      continuous.maxRadius,
    );
  }, continuous != null);
  useEffect(() => {
    pulseClock.setActive(continuous != null);
  }, [continuous, pulseClock]);

  const pulseRadius = useDerivedValue(() => {
    if (!pulse) return 0;
    if (!pulseWhileParked && viewEnd?.value != null) return 0; // scrolled back — no live pulse
    const t = onUpdate
      ? updateProgress.value
      : (pulseClockMs.value % pulse.interval) / pulse.duration;
    if (t >= 1) return 0;
    return MIN_PULSE_RADIUS + t * (pulse.maxRadius - MIN_PULSE_RADIUS);
  });

  const pulseOpacity = useDerivedValue(() => {
    if (!pulse) return 0;
    if (!pulseWhileParked && viewEnd?.value != null) return 0; // scrolled back — no live pulse
    const t = onUpdate
      ? updateProgress.value
      : (pulseClockMs.value % pulse.interval) / pulse.duration;
    if (t >= 1) return 0;
    return pulse.opacity * (1 - t);
  });

  return (
    <Group>
      {onUpdate && reading && (
        <PulseOnChange
          reading={reading}
          pulse={updatePulse}
          duration={pulse.duration}
          interval={pulse.interval}
          viewEnd={pulseWhileParked ? undefined : viewEnd}
          isFrameLoopActive={isFrameLoopActive}
        />
      )}
      {pulse && (
        <Circle
          cx={dotX}
          cy={dotY}
          r={pulseRadius}
          color={dotColor}
          style="stroke"
          strokeWidth={pulse.strokeWidth}
          opacity={pulseOpacity}
        />
      )}

      {glow && (
        <Circle
          cx={dotX}
          cy={dotY}
          r={glow.radius}
          color={glow.color ?? dotColor}
          opacity={glow.opacity}
        >
          <BlurMask blur={glow.blur} style="normal" />
        </Circle>
      )}

      {ring && (
        <Circle
          cx={dotX}
          cy={dotY}
          r={radius + ring.width}
          color={ring.color ?? palette.badgeOuterBg}
        />
      )}

      <Circle cx={dotX} cy={dotY} r={radius} color={dotColor} />
    </Group>
  );
}
