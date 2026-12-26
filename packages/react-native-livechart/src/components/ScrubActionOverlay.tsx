import {
  Circle,
  DashPathEffect,
  Group,
  Line,
  RoundedRect,
  Text as SkiaText,
  type SkFont,
} from "@shopify/react-native-skia";
import { useDerivedValue, useSharedValue, type SharedValue } from "react-native-reanimated";

import type { ChartEngineLayout } from "../core/useLiveChartEngine";
import type { ChartPadding } from "../draw/line";
import {
  HIDDEN_ACTION_BADGE,
  HIDDEN_TIME_BADGE,
  type ActionBadgeLayout,
  type TimeBadgeLayout,
} from "../hooks/crosshairShared";
import { useFields } from "../hooks/useFields";
import type { LiveChartPalette } from "../types";

/** Default dash for the horizontal level line. */
const LEVEL_DASH = [4, 4];

const ACTION_FIELDS = [
  "hasIcon", "iconCx", "iconCy", "iconR", "hasPrice",
  "priceX", "priceY", "priceW", "priceH", "priceTextX", "priceText", "textY",
] as const;
const TIME_FIELDS = ["visible", "x", "y", "w", "h", "textX", "textY", "timeText"] as const;

/**
 * Scrub-action ("order ticket") overlay: the locked reticle (a horizontal price
 * level line + a faint vertical line crossing at the reticle) and the right-gutter
 * action badge — a circular icon button + a separate price pill. All keyed off the
 * lock SharedValues, so it tracks the reticle on the UI thread without re-renders.
 *
 * Mounted by `LiveChart` **outside** the degen-shake group so the rendered badge
 * stays aligned with the (untransformed) tap hit-test in {@link useCrosshair}.
 * Visibility rides on a 0/1 opacity driven by `lockActive` (no React remount).
 */
export function ScrubActionOverlay({
  lockActive,
  lockX,
  lockY,
  actionBadge,
  timeBadge,
  engine,
  padding,
  palette,
  font,
  icon,
  lineColor,
  background,
  iconColor,
  showVerticalLine = true,
  levelDash = LEVEL_DASH,
  levelStrokeWidth = 1,
}: {
  lockActive: SharedValue<boolean>;
  lockX: SharedValue<number>;
  lockY: SharedValue<number>;
  actionBadge: SharedValue<ActionBadgeLayout>;
  timeBadge?: SharedValue<TimeBadgeLayout>;
  engine: ChartEngineLayout;
  padding: ChartPadding;
  palette: LiveChartPalette;
  font: SkFont;
  icon: string;
  lineColor?: string;
  background?: string;
  iconColor?: string;
  /** Draw the faint vertical line. Off when another crosshair already draws it. Default true. */
  showVerticalLine?: boolean;
  /** Dash intervals for the horizontal level line; omit for `[4, 4]`. */
  levelDash?: number[];
  /** Horizontal level line width in px. Default 1. */
  levelStrokeWidth?: number;
}) {
  const opacity = useDerivedValue(() => (lockActive.value ? 1 : 0), [lockActive]);

  // Horizontal level line (the chosen price), full plot width.
  const hLeft = useDerivedValue(
    () => ({ x: padding.left, y: lockY.value }),
    [padding.left, lockY],
  );
  const hRight = useDerivedValue(
    () => ({ x: engine.canvasWidth.value - padding.right, y: lockY.value }),
    [engine.canvasWidth, padding.right, lockY],
  );

  // Faint vertical line at the reticle X, full plot height.
  const vTop = useDerivedValue(
    () => ({ x: lockX.value, y: padding.top }),
    [lockX, padding.top],
  );
  const vBottom = useDerivedValue(
    () => ({ x: lockX.value, y: engine.canvasHeight.value - padding.bottom }),
    [lockX, engine.canvasHeight, padding.bottom],
  );

  // Action badge — a circular icon button + a separate price pill (2px gap).
  // Center the icon by its *visual* bounds (not advance box) so a symbol like
  // "+" sits dead-center in the circle. The glyph bounds are constant, so measure
  // once and offset the per-frame circle center.
  const iconBounds = icon ? font.measureText(icon) : null;
  const iconOffX = iconBounds ? -iconBounds.x - iconBounds.width / 2 : 0;
  const iconOffY = iconBounds ? -iconBounds.y - iconBounds.height / 2 : 0;

  const badge = useFields(actionBadge, ACTION_FIELDS, HIDDEN_ACTION_BADGE);
  const { hasIcon, iconCx, iconCy, hasPrice, priceH } = badge;
  const iconOpacity = useDerivedValue(() => (hasIcon.get() ? 1 : 0), [hasIcon]);
  const iconGlyphX = useDerivedValue(() => iconCx.get() + iconOffX, [iconCx, iconOffX]);
  const iconGlyphY = useDerivedValue(() => iconCy.get() + iconOffY, [iconCy, iconOffY]);
  const priceOpacity = useDerivedValue(() => (hasPrice.get() ? 1 : 0), [hasPrice]);
  const priceR = useDerivedValue(() => priceH.get() / 2, [priceH]);

  // X-axis time pill (opt-in). `timeBadge` may be omitted; default to hidden.
  const hiddenTime = useSharedValue(HIDDEN_TIME_BADGE);
  const time = useFields(timeBadge ?? hiddenTime, TIME_FIELDS, HIDDEN_TIME_BADGE);
  const { visible: timeVisible, h: timeH } = time;
  const timeOpacity = useDerivedValue(() => (timeVisible.get() ? 1 : 0), [timeVisible]);
  const timeR = useDerivedValue(() => timeH.get() / 2, [timeH]);

  const levelColor = lineColor ?? palette.crosshairLine;
  const pillColor = background ?? palette.badgeBg;
  const labelColor = iconColor ?? palette.badgeText;

  return (
    <Group opacity={opacity}>
      <Line
        p1={hLeft}
        p2={hRight}
        color={levelColor}
        strokeWidth={levelStrokeWidth}
      >
        {levelDash.length > 0 ? <DashPathEffect intervals={levelDash} /> : null}
      </Line>
      {showVerticalLine ? (
        <Line p1={vTop} p2={vBottom} color={levelColor} strokeWidth={1}>
          <DashPathEffect intervals={[2, 4]} />
        </Line>
      ) : null}

      {/* Circular icon button (the action). */}
      <Group opacity={iconOpacity}>
        <Circle cx={iconCx} cy={iconCy} r={badge.iconR} color={pillColor} />
        <SkiaText
          x={iconGlyphX}
          y={iconGlyphY}
          text={icon}
          font={font}
          color={labelColor}
        />
      </Group>

      {/* Price pill (capsule). */}
      <Group opacity={priceOpacity}>
        <RoundedRect
          x={badge.priceX}
          y={badge.priceY}
          width={badge.priceW}
          height={priceH}
          r={priceR}
          color={pillColor}
        />
        <SkiaText
          x={badge.priceTextX}
          y={badge.textY}
          text={badge.priceText}
          font={font}
          color={labelColor}
        />
      </Group>

      {/* X-axis time pill (capsule) where the vertical line meets the axis. */}
      <Group opacity={timeOpacity}>
        <RoundedRect
          x={time.x}
          y={time.y}
          width={time.w}
          height={timeH}
          r={timeR}
          color={pillColor}
        />
        <SkiaText
          x={time.textX}
          y={time.textY}
          text={time.timeText}
          font={font}
          color={labelColor}
        />
      </Group>
    </Group>
  );
}
