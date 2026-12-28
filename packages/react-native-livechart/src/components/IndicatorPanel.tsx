import { DashPathEffect, Group, Path, type SkFont } from "@shopify/react-native-skia";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, type ReactNode } from "react";
import { useDerivedValue, useSharedValue, type SharedValue } from "react-native-reanimated";
import type { ChartEngineLayout } from "../core/useLiveChartEngine";
import { buildCandleBodyPath } from "../draw/candleBodyPath";
import { gutterCenteredTextLeftX, type ChartPadding } from "../draw/line";
import type { VolumeBar } from "../draw/volume";
import type { TooltipLayout } from "../hooks/crosshairShared";
import { indicatorPanelEdge, indicatorPanelPadding, type IndicatorPanelArea } from "../hooks/useIndicatorPanels";
import { useLatestCallback } from "../hooks/useLatestCallback";
import type { PanelDrag } from "../hooks/usePanelResize";
import { usePathBuilder } from "../hooks/usePathBuilder";
import { measureFontTextWidth } from "../lib/measureFontTextWidth";
import {
  averageTrueRange,
  firstAfter,
  formatIndicatorValue,
  indicatorName,
  indicatorPointAt,
  macdHistogram,
  macdLine,
  macdSignal,
  relativeStrength,
  stochasticD,
  stochasticK,
  tradedVolume,
  type IndicatorCalculation,
  type IndicatorMemory,
  type IndicatorReadouts,
} from "../math/indicators";
import type {
  AtrProps,
  IndicatorBarsProps,
  IndicatorPanelProps,
  IndicatorPrice,
  LiveChartPalette,
  MacdProps,
  RsiProps,
  StochasticProps,
  VolumeProps,
} from "../types";
import { ColoredTexts, type ColoredText } from "./ColoredTexts";
import {
  CalculatedLine,
  IndicatorScaleContext,
  SeriesPrices,
  useIndicatorChart,
  useIndicatorSource,
  useIndicatorValues,
  type IndicatorRanges,
} from "./Indicator";

const DEFAULT_HEIGHT = 72;
/** Space (px) between a panel's edges and its values. */
const INNER_GAP = 4;
const LEGEND_GAP = 8;
/** Length (px) of the mark on an edge that can be dragged. */
const GRAB_MARK = 28;
const RSI_GUIDES = [30, 70];
const RSI_COLOR = "#7e57c2";
const MACD_COLOR = "#2962ff";
const SIGNAL_COLOR = "#ff6d00";

const legendHeight = (font: SkFont) => font.getSize() + INNER_GAP * 2;

/**
 * A strip above or below the price plot with a scale of its own, for `Indicator`
 * and `IndicatorBars`. The price plot shrinks to make room.
 */
export function IndicatorPanel({
  position = "bottom",
  height = DEFAULT_HEIGHT,
  label = "",
  formatValue = formatIndicatorValue,
  resizable = false,
  onResize,
  children,
  ...scale
}: IndicatorPanelProps) {
  const { panels, setPanel } = useIndicatorChart();
  const id = useId();
  const handleResize = useLatestCallback((next: number) => onResize?.(next));
  useLayoutEffect(() => {
    setPanel(id, { position, height, label, formatValue, resizable, onResize: handleResize });
  }, [setPanel, id, position, height, label, formatValue, resizable, handleResize]);
  useEffect(() => () => setPanel(id, null), [setPanel, id]);
  const area = panels.find((panel) => panel.id === id);
  // The chart gives it a place on its next render.
  return area ? (
    <PanelContent {...scale} area={area}>
      {children}
    </PanelContent>
  ) : null;
}

const NO_GUIDES: number[] = [];

function PanelContent({
  area,
  min,
  max,
  guides = NO_GUIDES,
  seriesId,
  children,
}: Pick<IndicatorPanelProps, "min" | "max" | "guides" | "seriesId" | "children"> & { area: IndicatorPanelArea }) {
  const { engine, palette, font, left, right, axisSide } = useIndicatorChart();
  const { canvasWidth, canvasHeight } = engine;
  const ranges = useSharedValue<IndicatorRanges>({});
  const bounds = useDerivedValue(() => {
    const visible = Object.values(ranges.get()).flat().concat(guides);
    const low = min ?? (visible.length ? Math.min(...visible) : 0);
    const high = max ?? (visible.length ? Math.max(...visible) : 1);
    return low < high ? { min: low, max: high } : { min: low - 1, max: low + 1 };
  }, [ranges, min, max, guides]);
  const { id, position, height, offset } = area;
  const inset = legendHeight(font);
  const padding = useDerivedValue(() => {
    const box = indicatorPanelPadding({ position, height, offset }, left, right, canvasHeight.get(), inset);
    return { ...box, bottom: box.bottom + INNER_GAP };
  }, [position, height, offset, left, right, canvasHeight, inset]);
  const clip = useDerivedValue(() => {
    const { top } = indicatorPanelPadding({ position, height, offset }, left, right, canvasHeight.get());
    return { x: left, y: top, width: Math.max(0, canvasWidth.get() - left - right), height };
  }, [position, height, offset, left, right, canvasHeight, canvasWidth]);
  const scale = useMemo(
    () => ({ panel: id, ranges, bounds, padding, clip }),
    [id, ranges, bounds, padding, clip],
  );

  const edgeBuilder = usePathBuilder();
  const edge = useDerivedValue(() => {
    const line = edgeBuilder.get();
    const { x, y, width } = clip.get();
    // Along the side that faces the price plot.
    const edgeY = position === "bottom" ? y : y + height;
    line.moveTo(x, edgeY);
    line.lineTo(x + width, edgeY);
    return line.detach();
  }, [edgeBuilder, clip, position, height]);
  const guideBuilder = usePathBuilder();
  const guideLines = useDerivedValue(() => {
    const line = guideBuilder.get();
    const { x, width } = clip.get();
    for (const guide of guides) {
      const y = valueY(guide, bounds.get(), padding.get(), canvasHeight.get());
      line.moveTo(x, y);
      line.lineTo(x + width, y);
    }
    return line.detach();
  }, [guideBuilder, clip, guides, bounds, padding, canvasHeight]);
  const { gridLabel } = palette;
  const { formatValue } = area;
  const guideLabels = useDerivedValue<ColoredText[]>(() => {
    const gutter = axisSide === "left" ? left : right;
    const { ascent, descent } = font.getMetrics();
    return guides.flatMap((guide) => {
      const text = Number.isInteger(guide) ? `${guide}` : formatValue(guide);
      const width = measureFontTextWidth(font, text);
      if (axisSide === null || width > gutter) return [];
      return {
        text,
        color: gridLabel,
        x: axisSide === "left" ? (left - width) / 2 : gutterCenteredTextLeftX(canvasWidth.get(), right, width),
        y: valueY(guide, bounds.get(), padding.get(), canvasHeight.get()) - (ascent + descent) / 2,
      };
    });
  }, [guides, axisSide, left, right, font, formatValue, gridLabel, canvasWidth, canvasHeight, bounds, padding]);

  return (
    <IndicatorScaleContext.Provider value={scale}>
      <Path path={edge} style="stroke" strokeWidth={1} color={palette.gridLine} />
      {guides.length > 0 ? (
        <>
          <Path path={guideLines} style="stroke" strokeWidth={1} color={palette.gridLine}>
            <DashPathEffect intervals={[4, 4]} />
          </Path>
          <ColoredTexts texts={guideLabels} font={font} />
        </>
      ) : null}
      <SeriesPrices seriesId={seriesId}>{children}</SeriesPrices>
    </IndicatorScaleContext.Provider>
  );
}

function valueY(
  value: number,
  { min, max }: { min: number; max: number },
  padding: ChartPadding,
  canvasHeight: number,
): number {
  "worklet";
  const height = canvasHeight - padding.top - padding.bottom;
  return padding.top + ((max - value) / (max - min)) * height;
}

/**
 * Each panel's name and values: at the crosshair while there is one, otherwise the
 * latest. Drawn above the crosshair, whose fade would hide them.
 */
export function IndicatorLegends({
  areas,
  readouts,
  scrubTime,
  lockTime,
  engine,
  padding,
  palette,
  font,
  tooltip,
}: {
  areas: IndicatorPanelArea[];
  readouts: SharedValue<IndicatorReadouts>;
  scrubTime: SharedValue<number>;
  /** Time of a placed order ticket, or -1. */
  lockTime?: SharedValue<number>;
  engine: ChartEngineLayout;
  padding: ChartPadding;
  palette: LiveChartPalette;
  font: SkFont;
  /** The chart's own tooltip, drawn before this and tall enough to reach a panel. */
  tooltip?: { layout: SharedValue<TooltipLayout>; opacity: SharedValue<number> } | null;
}) {
  const { canvasHeight } = engine;
  const { left, right } = padding;
  const { gridLabel } = palette;
  const texts = useDerivedValue<ColoredText[]>(() => {
    const height = canvasHeight.get();
    const locked = lockTime?.get() ?? -1;
    const time = locked >= 0 ? locked : scrubTime.get();
    const all = Object.values(readouts.get());
    const { ascent } = font.getMetrics();
    const result: ColoredText[] = [];
    const titles = areas.map(({ id, label }) => ({
      label, series: all.find(({ panel }) => panel === id)?.series ?? null,
    }));
    for (let i = 0; i < areas.length; i++) {
      const area = areas[i];
      const y = indicatorPanelPadding(area, left, right, height).top + INNER_GAP - ascent;
      let x = left + INNER_GAP;
      const add = (text: string, color: string) => {
        result.push({ text, color, x, y });
        x += measureFontTextWidth(font, text) + LEGEND_GAP;
      };
      if (area.label) add(indicatorName(titles[i], titles), gridLabel);
      for (const { panel, points, colors, candleWidth } of all) {
        if (panel !== area.id) continue;
        const point =
          time >= 0 ? indicatorPointAt(points, time, candleWidth) : points[points.length - 1];
        add(point ? area.formatValue(point.value) : "–", point ? colors[point.up ? 0 : 1] : gridLabel);
      }
    }
    return result;
  }, [areas, readouts, scrubTime, lockTime, canvasHeight, left, right, gridLabel, font]);
  const legends = <ColoredTexts texts={texts} font={font} />;
  return tooltip ? <OutsideTooltip {...tooltip}>{legends}</OutsideTooltip> : legends;
}

function OutsideTooltip({
  layout,
  opacity,
  children,
}: {
  layout: SharedValue<TooltipLayout>;
  opacity: SharedValue<number>;
  children: ReactNode;
}) {
  const box = useDerivedValue(() => {
    if (opacity.get() === 0) return { x: 0, y: 0, width: 0, height: 0 };
    const { x, y, w, h } = layout.get();
    return { x, y, width: w, height: h };
  });
  return (
    <Group clip={box} invertClip>
      {children}
    </Group>
  );
}

/** Marks the edges that can be dragged, and draws the one that is where the finger has it. */
export function PanelDividers({
  areas,
  drag,
  engine,
  padding,
  palette,
}: {
  areas: IndicatorPanelArea[];
  drag: SharedValue<PanelDrag | null>;
  engine: ChartEngineLayout;
  padding: ChartPadding;
  palette: LiveChartPalette;
}) {
  const { canvasWidth, canvasHeight } = engine;
  const { left, right } = padding;
  const markBuilder = usePathBuilder();
  const marks = useDerivedValue(() => {
    const line = markBuilder.get();
    const dragged = drag.get();
    const middle = (left + canvasWidth.get() - right) / 2;
    for (const { id, position, height, offset, resizable } of areas) {
      if (!resizable) continue;
      const now = dragged?.id === id ? dragged.height : height;
      const y = indicatorPanelEdge({ position, height: now, offset }, canvasHeight.get());
      line.moveTo(middle - GRAB_MARK / 2, y);
      line.lineTo(middle + GRAB_MARK / 2, y);
    }
    return line.detach();
  }, [markBuilder, drag, areas, left, right, canvasWidth, canvasHeight]);
  const dividerBuilder = usePathBuilder();
  const divider = useDerivedValue(() => {
    const line = dividerBuilder.get();
    const dragged = drag.get();
    const area = areas.find(({ id }) => id === dragged?.id);
    if (area && dragged) {
      const { position, offset } = area;
      const y = indicatorPanelEdge({ position, height: dragged.height, offset }, canvasHeight.get());
      line.moveTo(left, y);
      line.lineTo(canvasWidth.get() - right, y);
    }
    return line.detach();
  }, [dividerBuilder, drag, areas, left, right, canvasWidth, canvasHeight]);
  return (
    <>
      <Path path={divider} style="stroke" strokeWidth={2} color={palette.line} />
      <Path path={marks} style="stroke" strokeWidth={4} strokeCap="round" color={palette.gridLabel} />
    </>
  );
}

/** The price plot's indicators, in the space the tooltip keeps for them. */
export function IndicatorTooltipRows({
  tooltipLayout,
  font,
}: {
  tooltipLayout: SharedValue<TooltipLayout>;
  font: SkFont;
}) {
  const rows = useDerivedValue(() => tooltipLayout.get().indicatorRows ?? []);
  return <ColoredTexts texts={rows} font={font} />;
}

/** Bars from zero, one per price. Place it inside an `IndicatorPanel`. */
export function IndicatorBars({ compute, ...bars }: IndicatorBarsProps) {
  return <CalculatedBars {...bars} compute={compute} />;
}

type BarsProps = Omit<IndicatorBarsProps, "compute"> & IndicatorCalculation;

/** An indicator's bars, with one of our formulas or the app's. */
export function CalculatedBars({ seriesId, ...bars }: BarsProps) {
  return (
    <SeriesPrices seriesId={seriesId}>
      <PanelBars {...bars} />
    </SeriesPrices>
  );
}

function PanelBars({
  compute,
  isBuiltIn,
  label = "",
  opacity = 1,
  colorBy = "value",
  upColor,
  downColor,
}: Omit<BarsProps, "seriesId">) {
  const { engine, palette, metrics } = useIndicatorChart();
  const { prices } = useIndicatorSource();
  const { bounds, padding, clip } = useContext(IndicatorScaleContext)!;
  if (!bounds) throw new Error("IndicatorBars must be placed inside an IndicatorPanel.");
  const { timestamp, displayWindow, canvasWidth, canvasHeight } = engine;
  const colors = { up: upColor ?? palette.candleUp, down: downColor ?? palette.candleDown };
  const points = useIndicatorValues({
    compute, isBuiltIn, label, upColor: colors.up, downColor: colors.down, colorBy, includeInRange: true, fromZero: true,
  });

  const upBuilder = usePathBuilder();
  const downBuilder = usePathBuilder();
  const { bodyWidthRatio, minGapPx, maxBodyPx } = metrics;
  const paths = useDerivedValue(() => {
    const { all } = points.get();
    const { candleWidth } = prices.get();
    const box = padding.get();
    const height = canvasHeight.get();
    const window = displayWindow.get();
    const end = timestamp.get();
    const start = end - window;
    const perSecond = (canvasWidth.get() - box.left - box.right) / window;
    const zeroY = valueY(0, bounds.get(), box, height);
    const bars: VolumeBar[] = [];
    // From the last one that can reach into view: the first after the right edge.
    for (let i = Math.min(firstAfter(all, end), all.length - 1); i >= 0; i--) {
      const { time, value, up } = all[i];
      // A line's points have no width of their own, so a bar fills the way from the last one.
      const seconds = candleWidth ?? time - all[Math.max(0, i - 1)].time;
      if (time + seconds / 2 < start) break;
      const slot = seconds * perSecond;
      const w = Math.max(1, Math.min(slot * bodyWidthRatio, slot - minGapPx, maxBodyPx));
      const y = valueY(value, bounds.get(), box, height);
      bars.push({
        x: box.left + (time - start) * perSecond - w / 2, y: Math.min(y, zeroY), w, h: Math.abs(y - zeroY), up,
      });
    }
    return {
      up: buildCandleBodyPath(upBuilder.get(), bars, true, 0),
      down: buildCandleBodyPath(downBuilder.get(), bars, false, 0),
    };
  });
  const upPath = useDerivedValue(() => paths.get().up);
  const downPath = useDerivedValue(() => paths.get().down);

  return (
    <Group opacity={opacity} clip={clip}>
      <Path path={upPath} style="fill" color={colors.up} />
      <Path path={downPath} style="fill" color={colors.down} />
    </Group>
  );
}

/** Relative strength index in a panel: how one-sided the last `period` moves were. */
export function Rsi({
  period = 14,
  color = RSI_COLOR,
  strokeWidth,
  guides = RSI_GUIDES,
  label = `RSI ${period}`,
  ...panel
}: RsiProps) {
  const compute = useCallback(
    (prices: IndicatorPrice[], memory?: IndicatorMemory) => {
      "worklet";
      return relativeStrength(prices, period, memory);
    },
    [period],
  );
  return (
    <IndicatorPanel {...panel} label={label} guides={guides}>
      <CalculatedLine isBuiltIn compute={compute} label={label} color={color} strokeWidth={strokeWidth} />
    </IndicatorPanel>
  );
}

/** Moving average convergence divergence in a panel: histogram, MACD and signal line. */
export function Macd({
  fast = 12,
  slow = 26,
  signal = 9,
  color = MACD_COLOR,
  signalColor = SIGNAL_COLOR,
  upColor,
  downColor,
  strokeWidth,
  label = `MACD ${fast} ${slow} ${signal}`,
  ...panel
}: MacdProps) {
  const histogram = useCallback(
    (prices: IndicatorPrice[], memory?: IndicatorMemory) => {
      "worklet";
      return macdHistogram(prices, fast, slow, signal, memory);
    },
    [fast, slow, signal],
  );
  const line = useCallback(
    (prices: IndicatorPrice[], memory?: IndicatorMemory) => {
      "worklet";
      return macdLine(prices, fast, slow, memory);
    },
    [fast, slow],
  );
  const average = useCallback(
    (prices: IndicatorPrice[], memory?: IndicatorMemory) => {
      "worklet";
      return macdSignal(prices, fast, slow, signal, memory);
    },
    [fast, slow, signal],
  );
  return (
    <IndicatorPanel {...panel} label={label}>
      <CalculatedBars isBuiltIn compute={histogram} label="Histogram" upColor={upColor} downColor={downColor} opacity={0.5} />
      <CalculatedLine isBuiltIn compute={line} label="MACD" color={color} strokeWidth={strokeWidth} />
      <CalculatedLine isBuiltIn compute={average} label="Signal" color={signalColor} strokeWidth={strokeWidth} />
    </IndicatorPanel>
  );
}

/** Traded volume in a panel, one bar per candle. Needs candles with `volume`. */
export function Volume({ upColor, downColor, opacity = 0.6, label = "Vol", ...panel }: VolumeProps) {
  return (
    <IndicatorPanel {...panel} label={label}>
      <CalculatedBars
        isBuiltIn
        compute={tradedVolume}
        label={label}
        colorBy="candle"
        upColor={upColor}
        downColor={downColor}
        opacity={opacity}
      />
    </IndicatorPanel>
  );
}

const STOCHASTIC_GUIDES = [20, 80];
const ATR_COLOR = "#26a69a";

/** Stochastic oscillator in a panel: where the price is in its recent range, and that averaged. */
export function Stochastic({
  period = 14,
  smoothK = 1,
  smoothD = 3,
  color = MACD_COLOR,
  signalColor = SIGNAL_COLOR,
  strokeWidth,
  guides = STOCHASTIC_GUIDES,
  label = `Stoch ${period} ${smoothK} ${smoothD}`,
  ...panel
}: StochasticProps) {
  const line = useCallback(
    (prices: IndicatorPrice[], memory?: IndicatorMemory) => {
      "worklet";
      return stochasticK(prices, period, smoothK, memory);
    },
    [period, smoothK],
  );
  const average = useCallback(
    (prices: IndicatorPrice[], memory?: IndicatorMemory) => {
      "worklet";
      return stochasticD(prices, period, smoothK, smoothD, memory);
    },
    [period, smoothK, smoothD],
  );
  return (
    <IndicatorPanel {...panel} label={label} guides={guides}>
      <CalculatedLine isBuiltIn compute={line} label="%K" color={color} strokeWidth={strokeWidth} />
      <CalculatedLine isBuiltIn compute={average} label="%D" color={signalColor} strokeWidth={strokeWidth} />
    </IndicatorPanel>
  );
}

/** Average true range in a panel: how far a candle usually moves, in the price's own unit. */
export function Atr({
  period = 14,
  color = ATR_COLOR,
  strokeWidth,
  label = `ATR ${period}`,
  ...panel
}: AtrProps) {
  const compute = useCallback(
    (prices: IndicatorPrice[], memory?: IndicatorMemory) => {
      "worklet";
      return averageTrueRange(prices, period, memory);
    },
    [period],
  );
  return (
    <IndicatorPanel {...panel} label={label}>
      <CalculatedLine isBuiltIn compute={compute} label={label} color={color} strokeWidth={strokeWidth} />
    </IndicatorPanel>
  );
}
