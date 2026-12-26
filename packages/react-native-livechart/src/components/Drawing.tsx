import { DashPathEffect, Group, Path, Rect, type SkFont } from "@shopify/react-native-skia";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { useDerivedValue, type SharedValue } from "react-native-reanimated";
import { readDrawingView, type DrawingLayerState } from "../hooks/useDrawings";
import { useLatestCallback } from "../hooks/useLatestCallback";
import { usePathBuilder } from "../hooks/usePathBuilder";
import { measureFontTextWidth, type TextWidthCache } from "../lib/measureFontTextWidth";
import {
  boxLabelPlace,
  cornersBox,
  draggedEnds,
  drawingHandles,
  drawingLines,
  formatLevel,
  HANDLE_RADIUS,
  labelBaseline,
  levelsBox,
  levelValue,
  measureText,
  type DrawingShape,
} from "../math/drawings";
import type {
  Drawing,
  FibonacciLevelsProps,
  HorizontalLineProps,
  LiveChartPalette,
  MeasureProps,
  RectangleProps,
  TrendLineProps,
} from "../types";
import { ColoredTexts, type ColoredText } from "./ColoredTexts";

const FIBONACCI_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const FILL_OPACITY = 0.08;
/** Space (px) between a level's line and its label. */
const LABEL_GAP = 4;
/** Space (px) around a label that its background covers. */
const PATCH_MARGIN = 3;
/** Off the canvas: the outline of an empty box is still a dot. */
const NO_BOX = { x: -100, y: -100, width: 0, height: 0 };
const HORIZONTAL: DrawingShape = { kind: "horizontal" };
const BOX: DrawingShape = { kind: "box" };

interface DrawingChart extends DrawingLayerState {
  palette: LiveChartPalette;
  font: SkFont;
  formatValue: (value: number) => string;
  /** The axis is in percent or index points, and so are the drawings. */
  isRebased: boolean;
}

const DrawingContext = createContext<DrawingChart | null>(null);

/** Hands the chart to the drawings among its children. */
export function DrawingLayer({
  layer,
  palette,
  font,
  formatValue,
  isRebased,
  children,
}: Omit<DrawingChart, keyof DrawingLayerState> & { layer: DrawingLayerState; children: ReactNode }) {
  const chart = useMemo(
    () => ({ ...layer, palette, font, formatValue, isRebased }),
    [layer, palette, font, formatValue, isRebased],
  );
  return <DrawingContext.Provider value={chart}>{children}</DrawingContext.Provider>;
}

function useDrawingChart(): DrawingChart {
  const chart = useContext(DrawingContext);
  if (!chart) throw new Error("Drawings must be placed inside a LiveChart or LiveChartSeries.");
  return chart;
}

/**
 * Registers a drawing and returns where it is on the canvas now, or `null`. `shape`
 * must keep its identity between renders.
 */
function useDrawing(
  { from, to, onChange }: Partial<Drawing> & Pick<TrendLineProps, "onChange">,
  shape: DrawingShape,
) {
  const { scale, drag, setDrawing, removeDrawing, settle } = useDrawingChart();
  const id = useId();
  // By content, so points written inline in the app's render change nothing.
  const key = JSON.stringify(from && to ? { from, to } : null);
  const ends = useMemo<Drawing | null>(() => JSON.parse(key), [key]);

  const shown = useDerivedValue(() => {
    const view = readDrawingView(scale);
    const moving = drag.get();
    const current = view && moving?.id === id ? draggedEnds(moving, view) : ends;
    if (!view || !current) return null;
    return {
      ends: current,
      view,
      ...drawingLines(current, shape, view),
      handles: drawingHandles(current, shape, view),
    };
  }, [scale, drag, id, ends, shape]);

  const isEditable = onChange !== undefined;
  const emitChange = useLatestCallback((drawing: Drawing) => onChange?.(drawing));
  useLayoutEffect(() => {
    if (isEditable) setDrawing({ id, ends, shape }, emitChange);
    else removeDrawing(id);
  }, [isEditable, id, ends, shape, emitChange, setDrawing, removeDrawing]);
  useEffect(() => () => removeDrawing(id), [id, removeDrawing]);
  // After `shown` took over the new ends, so both reach the screen in one frame.
  useEffect(() => {
    settle(id);
  }, [ends, settle, id]);
  return shown;
}

type Shown = ReturnType<typeof useDrawing>;
type Stroke = Pick<TrendLineProps, "strokeWidth" | "opacity" | "intervals"> & { color: string };

function DrawingPath({
  shown,
  part,
  color,
  strokeWidth = 1.5,
  opacity = 1,
  intervals,
}: Stroke & { shown: Shown; part: "trend" | "levels" }) {
  const builder = usePathBuilder();
  const path = useDerivedValue(() => {
    const lines = builder.get();
    const current = shown.get();
    const trend = current?.trend ? [current.trend] : [];
    for (const { x1, y1, x2, y2 } of part === "trend" ? trend : (current?.levels ?? [])) {
      lines.moveTo(x1, y1);
      lines.lineTo(x2, y2);
    }
    return lines.detach();
  }, [builder, shown, part]);
  return (
    <Path path={path} style="stroke" strokeWidth={strokeWidth} color={color} opacity={opacity}>
      {intervals ? <DashPathEffect intervals={intervals} /> : null}
    </Path>
  );
}

function DrawingHandles({ shown, color }: { shown: Shown; color: string | SharedValue<string> }) {
  const { palette } = useDrawingChart();
  const builder = usePathBuilder();
  const path = useDerivedValue(() => {
    const circles = builder.get();
    for (const { x, y } of shown.get()?.handles ?? []) circles.addCircle(x, y, HANDLE_RADIUS);
    return circles.detach();
  }, [builder, shown]);
  return (
    <>
      <Path path={path} color={`rgb(${palette.bgRgb.join(",")})`} />
      <Path path={path} style="stroke" strokeWidth={1.5} color={color} />
    </>
  );
}

/** A drawing's label, on a patch of background so that it can be read over the prices. */
function DrawingLabel({ label }: { label: SharedValue<ColoredText[]> }) {
  const { palette, font } = useDrawingChart();
  const textWidth = useRef<TextWidthCache>({});
  const patch = useDerivedValue(() => {
    const [shown] = label.get();
    if (!shown) return NO_BOX;
    const size = font.getSize();
    return {
      x: shown.x - PATCH_MARGIN,
      y: shown.y - size,
      width: measureFontTextWidth(font, shown.text, textWidth.current) + PATCH_MARGIN * 2,
      height: size + PATCH_MARGIN,
    };
  }, [label, font]);
  return (
    <>
      <Rect rect={patch} color={`rgb(${palette.bgRgb.join(",")})`} opacity={0.85} />
      <ColoredTexts texts={label} font={font} />
    </>
  );
}

/** Keeps a drawing off the axes and the panels. */
function DrawingClip({ opacity = 1, children }: { opacity?: number; children: ReactNode }) {
  const { canvasWidth, canvasHeight, padding } = useDrawingChart().scale;
  const { top, right, bottom, left } = padding;
  const clip = useDerivedValue(
    () => ({
      x: left,
      y: top,
      width: Math.max(0, canvasWidth.get() - left - right),
      height: Math.max(0, canvasHeight.get() - top - bottom),
    }),
    [canvasWidth, canvasHeight, top, right, bottom, left],
  );
  return (
    <Group opacity={opacity} clip={clip}>
      {children}
    </Group>
  );
}

/**
 * A line between two points in time and price. Place it inside the chart. With
 * `onChange` the user can move it, or draw it when it has no ends yet.
 */
export function TrendLine(props: TrendLineProps) {
  const { onChange, extend = "none", color, strokeWidth, opacity, intervals } = props;
  const { palette } = useDrawingChart();
  const shape = useMemo<DrawingShape>(() => ({ kind: "trend", extend }), [extend]);
  const shown = useDrawing(props, shape);
  const lineColor = color ?? palette.line;
  return (
    <DrawingClip opacity={opacity}>
      <DrawingPath
        shown={shown}
        part="trend"
        color={lineColor}
        strokeWidth={strokeWidth}
        intervals={intervals}
      />
      {onChange ? <DrawingHandles shown={shown} color={lineColor} /> : null}
    </DrawingClip>
  );
}

/**
 * A price level across the whole plot, labelled with its price. With `onChange` the
 * user can move it up and down, or place it when it has no `value` yet.
 */
export function HorizontalLine({
  value,
  onChange,
  color,
  strokeWidth,
  opacity,
  intervals,
}: HorizontalLineProps) {
  const { palette, font, formatValue } = useDrawingChart();
  // At any time: it has none.
  const point = value === undefined ? undefined : { time: 0, value };
  const shown = useDrawing(
    { from: point, to: point, onChange: onChange && (({ to }) => onChange(to.value)) },
    HORIZONTAL,
  );
  const lineColor = color ?? palette.line;
  const label = useDerivedValue<ColoredText[]>(() => {
    const current = shown.get();
    if (!current?.trend) return [];
    const { ends, view, trend } = current;
    return [{
      text: formatValue(ends.to.value),
      color: lineColor,
      x: trend.x1 + LABEL_GAP,
      y: labelBaseline(trend.y1, font.getSize(), LABEL_GAP, view),
    }];
  }, [shown, formatValue, lineColor, font]);
  return (
    <DrawingClip opacity={opacity}>
      <DrawingPath
        shown={shown}
        part="trend"
        color={lineColor}
        strokeWidth={strokeWidth}
        intervals={intervals}
      />
      <DrawingLabel label={label} />
      {onChange ? <DrawingHandles shown={shown} color={lineColor} /> : null}
    </DrawingClip>
  );
}

function DrawingBox({
  shown,
  color,
  strokeWidth = 1.5,
  intervals,
}: Pick<TrendLineProps, "strokeWidth" | "intervals"> & {
  shown: Shown;
  color: string | SharedValue<string>;
}) {
  const box = useDerivedValue(() => {
    const current = shown.get();
    return current ? cornersBox(current.ends, current.view) : NO_BOX;
  }, [shown]);
  return (
    <>
      <Rect rect={box} color={color} opacity={FILL_OPACITY} />
      <Rect rect={box} style="stroke" strokeWidth={strokeWidth} color={color}>
        {intervals ? <DashPathEffect intervals={intervals} /> : null}
      </Rect>
    </>
  );
}

/**
 * A filled box with two points in time and price as opposite corners. With `onChange`
 * the user can drag any corner, or an edge to move all of it.
 */
export function Rectangle(props: RectangleProps) {
  const { onChange, color, strokeWidth, opacity, intervals } = props;
  const { palette } = useDrawingChart();
  const shown = useDrawing(props, BOX);
  const boxColor = color ?? palette.line;
  return (
    <DrawingClip opacity={opacity}>
      <DrawingBox shown={shown} color={boxColor} strokeWidth={strokeWidth} intervals={intervals} />
      {onChange ? <DrawingHandles shown={shown} color={boxColor} /> : null}
    </DrawingClip>
  );
}

/**
 * How far the price moved from `from` to `to`, in how much time. Green when it rose and
 * red when it fell. Behaves like `Rectangle`.
 */
export function Measure(props: MeasureProps) {
  const { onChange, strokeWidth = 1, opacity, intervals } = props;
  const { palette, font, formatValue, isRebased } = useDrawingChart();
  const { candleUp, candleDown } = palette;
  const shown = useDrawing(props, BOX);
  const color = useDerivedValue(() => {
    const ends = shown.get()?.ends;
    return ends && ends.to.value < ends.from.value ? candleDown : candleUp;
  }, [shown, candleUp, candleDown]);
  const textWidth = useRef<TextWidthCache>({});
  const label = useDerivedValue<ColoredText[]>(() => {
    const current = shown.get();
    if (!current) return [];
    const { ends, view } = current;
    const text = measureText(ends, formatValue, isRebased);
    const place = boxLabelPlace(
      cornersBox(ends, view),
      measureFontTextWidth(font, text, textWidth.current),
      font.getSize(),
      HANDLE_RADIUS + LABEL_GAP,
      view,
    );
    return place ? [{ text, color: color.get(), ...place }] : [];
  }, [shown, color, formatValue, isRebased, font]);
  return (
    <DrawingClip opacity={opacity}>
      <DrawingBox shown={shown} color={color} strokeWidth={strokeWidth} intervals={intervals} />
      <DrawingLabel label={label} />
      {onChange ? <DrawingHandles shown={shown} color={color} /> : null}
    </DrawingClip>
  );
}

/**
 * Fibonacci retracement levels of the move from `from` to `to`. Behaves like
 * `TrendLine`, and dragging any level moves the whole drawing.
 */
export function FibonacciLevels({ levels = FIBONACCI_LEVELS, ...props }: FibonacciLevelsProps) {
  const { onChange, extend = "none", color, strokeWidth = 1, opacity, intervals } = props;
  const { palette, font, formatValue } = useDrawingChart();
  // By content, like the ends.
  const key = JSON.stringify(levels);
  const shape = useMemo(
    () => ({ kind: "fibonacci" as const, extend, levels: JSON.parse(key) as number[] }),
    [key, extend],
  );
  const shown = useDrawing(props, shape);
  const lineColor = color ?? palette.line;

  const box = useDerivedValue(() => {
    const current = shown.get();
    return current && shape.levels.length ? levelsBox(current.ends, shape, current.view) : NO_BOX;
  }, [shown, shape]);
  const labels = useDerivedValue<ColoredText[]>(() => {
    const current = shown.get();
    if (!current) return [];
    return current.levels.map(({ level, x1, y1 }) => ({
      text: `${formatLevel(level)} (${formatValue(levelValue(current.ends, level))})`,
      color: lineColor,
      x: x1 + HANDLE_RADIUS + LABEL_GAP,
      y: y1 - LABEL_GAP,
    }));
  }, [shown, formatValue, lineColor]);
  return (
    <DrawingClip opacity={opacity}>
      <Rect rect={box} color={lineColor} opacity={FILL_OPACITY} />
      <DrawingPath
        shown={shown}
        part="levels"
        color={lineColor}
        strokeWidth={strokeWidth}
        intervals={intervals}
      />
      <DrawingPath
        shown={shown}
        part="trend"
        color={lineColor}
        strokeWidth={strokeWidth}
        opacity={0.5}
        intervals={[4, 4]}
      />
      <ColoredTexts texts={labels} font={font} />
      {onChange ? <DrawingHandles shown={shown} color={lineColor} /> : null}
    </DrawingClip>
  );
}
