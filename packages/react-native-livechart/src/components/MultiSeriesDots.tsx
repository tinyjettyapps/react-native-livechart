import { BlurMask, Circle, Group } from "@shopify/react-native-skia";

import { useEffect } from "react";
import {
  useAnimatedReaction,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import { lineTipX, livePriceY, type ChartPadding } from "../draw/line";
import type {
  ResolvedDotGlowConfig,
  ResolvedDotRingConfig,
  ResolvedPulseConfig,
} from "../core/resolveConfig";
import type { MultiEngineState } from "../core/useLiveChartEngine";
import { priceToFraction } from "../math/priceScale";
import type { SeriesConfig } from "../types";
import { pulseClockTime } from "./DotOverlay";
import { startUpdatePulse, useUpdatePulse, type UpdatePulse } from "./updatePulse";

const MIN_PULSE_RADIUS = 6;
const PULSE_STAGGER_MS = 200;

/** Plays a pulse when one series' value changes. Renders nothing. */
function PulseOnSeriesChange({
  series,
  index,
  pulse: { progress, startedAt },
  duration,
  interval,
  viewEnd,
  isFrameLoopActive,
}: {
  series: SharedValue<SeriesConfig[]>;
  index: number;
  pulse: UpdatePulse;
  duration: number;
  interval: number;
  viewEnd?: SharedValue<number | null>;
  isFrameLoopActive?: SharedValue<boolean>;
}) {
  useAnimatedReaction(
    () => {
      "worklet";
      const s = series.get()[index];
      return !s || s.visible === false ? null : { id: s.id, value: s.value };
    },
    (next, previous) => {
      "worklet";
      // Another id in this slot is a reorder, not an update.
      if (!next || !previous || next.id !== previous.id) return;
      if (!Number.isFinite(previous.value) || !Number.isFinite(next.value)) {
        return;
      }
      if (next.value === previous.value || viewEnd?.get() != null) return;
      if (isFrameLoopActive?.get() === false) return;
      startUpdatePulse(progress, startedAt, duration, interval);
    },
  );
  return null;
}

function SeriesDotAtIndex({
  index,
  engine,
  padding,
  color,
  radius,
  ring,
  glow = null,
  ringColor,
  pulse,
  viewEnd,
  isFrameLoopActive,
  pulseClockMs,
  series,
}: {
  pulseClockMs: SharedValue<number>;
  series?: SharedValue<SeriesConfig[]>;
  index: number;
  engine: MultiEngineState;
  padding: ChartPadding;
  color: string;
  radius: number;
  /** Crisp outer backing ring, or `null` for a flat circle. */
  ring: ResolvedDotRingConfig | null;
  /** Optional soft static glow; unlike `pulse`, it has no animation clock. */
  glow?: ResolvedDotGlowConfig | null;
  /** Fallback ring color when `ring.color` is unset (theme `badgeOuterBg`). */
  ringColor: string;
  pulse: ResolvedPulseConfig | null;
  /** Pan/zoom right-edge override — pulse is frozen-out while scrolled back. */
  viewEnd?: SharedValue<number | null>;
  isFrameLoopActive?: SharedValue<boolean>;
}) {
  const dotX = useDerivedValue(() => {
    const w = engine.canvasWidth.value;
    if (w === 0) return -100;
    return lineTipX(engine.timestamp.get(), engine.displayWindow.get(), engine.tipTime?.get() ?? engine.timestamp.get(), w, padding);
  });

  const dotY = useDerivedValue(() => {
    const h = engine.canvasHeight.value;
    if (h === 0) return -100;
    const s = engine.series.value;
    const displays = engine.displaySeriesValues.value;
    if (index >= s.length) return -100;
    const chartH = h - padding.top - padding.bottom;
    const dMin = engine.displayMin.value;
    const dMax = engine.displayMax.value;
    const valRange = dMax - dMin;
    const v = displays[index] ?? s[index].value;
    if (valRange === 0) return padding.top + chartH / 2;
    return livePriceY(
      padding.top + priceToFraction(v, dMin, dMax, engine.isLog) * chartH,
      padding,
      h,
      engine.easesRange,
    );
  });

  const opacity = useDerivedValue(() => {
    const s = engine.series.value;
    const op = engine.seriesOpacities.value;
    if (index >= s.length || index >= op.length) return 0;
    const head = engine.tipTime?.get() ?? engine.timestamp.get();
    if (s[index].data.length === 0 || s[index].data[0].time > head || head < engine.timestamp.get() - engine.displayWindow.get()) return 0;
    return op[index] ?? 0;
  });

  const onUpdate = pulse?.mode === "onUpdate";
  const updatePulse = useUpdatePulse();
  const updateProgress = updatePulse.progress;

  const pulseRadius = useDerivedValue(() => {
    // A live heartbeat would mislabel a frozen historical point.
    if (!pulse || viewEnd?.value != null) return 0;
    const t = onUpdate
      ? updateProgress.value
      : ((pulseClockMs.value + index * PULSE_STAGGER_MS) % pulse.interval) /
        pulse.duration;
    if (t >= 1) return 0;
    return MIN_PULSE_RADIUS + t * (pulse.maxRadius - MIN_PULSE_RADIUS);
  });

  const pulseOpacity = useDerivedValue(() => {
    if (!pulse || viewEnd?.value != null) return 0;
    const t = onUpdate
      ? updateProgress.value
      : ((pulseClockMs.value + index * PULSE_STAGGER_MS) % pulse.interval) /
        pulse.duration;
    if (t >= 1) return 0;
    return pulse.opacity * (1 - t);
  });

  return (
    <Group opacity={opacity}>
      {onUpdate && series && (
        <PulseOnSeriesChange
          series={series}
          index={index}
          pulse={updatePulse}
          duration={pulse.duration}
          interval={pulse.interval}
          viewEnd={viewEnd}
          isFrameLoopActive={isFrameLoopActive}
        />
      )}
      {pulse && (
        <Circle
          cx={dotX}
          cy={dotY}
          r={pulseRadius}
          color={color}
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
          color={glow.color ?? color}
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
          color={ring.color ?? ringColor}
        />
      )}
      <Circle cx={dotX} cy={dotY} r={radius} color={color} />
    </Group>
  );
}

export function MultiSeriesDots({
  engine,
  padding,
  colors,
  radius,
  ring,
  glow = null,
  ringColor,
  color,
  pulse,
  viewEnd,
  isFrameLoopActive,
  seriesCount,
  series,
}: {
  engine: MultiEngineState;
  padding: ChartPadding;
  colors: string[];
  radius: number;
  /** Crisp outer backing ring, or `null` for flat circles. */
  ring: ResolvedDotRingConfig | null;
  /** Optional soft static glow behind every series dot. */
  glow?: ResolvedDotGlowConfig | null;
  /** Fallback ring color when `ring.color` is unset (theme `badgeOuterBg`). */
  ringColor: string;
  /** Fill color override; falls back to each series' line color. */
  color: string | undefined;
  pulse: ResolvedPulseConfig | null;
  /** Pan/zoom right-edge override — pulse is frozen-out while scrolled back. */
  viewEnd?: SharedValue<number | null>;
  /** Runtime gate shared with the chart engine. */
  isFrameLoopActive?: SharedValue<boolean>;
  /** Number of live series slots to mount. */
  seriesCount: number;
  /** The app's series, which `pulse.mode: "onUpdate"` watches. */
  series?: SharedValue<SeriesConfig[]>;
}) {
  // Presentation time may advance only when a consumer publishes data. The
  // decorative heartbeat must follow display frames independently of it.
  const pulseClockMs = useSharedValue(0);
  const continuous = pulse?.mode === "onUpdate" ? null : pulse;
  const pulseClock = useFrameCallback((frame) => {
    if (!continuous || viewEnd?.get() != null || isFrameLoopActive?.get() === false) return;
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

  return (
    <Group>
      {Array.from({ length: seriesCount }, (_, i) => (
        <SeriesDotAtIndex
          key={i}
          index={i}
          engine={engine}
          padding={padding}
          color={color ?? colors[i] ?? "#ffffff"}
          radius={radius}
          ring={ring}
          glow={glow}
          ringColor={ringColor}
          pulse={pulse}
          viewEnd={viewEnd}
          isFrameLoopActive={isFrameLoopActive}
          pulseClockMs={pulseClockMs}
          series={series}
        />
      ))}
    </Group>
  );
}
