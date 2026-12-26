import { DashPathEffect, Group, Path, Rect, type SkFont } from "@shopify/react-native-skia";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  type ReactNode,
} from "react";
import { useDerivedValue } from "react-native-reanimated";
import { scheduleOnUI } from "react-native-worklets";
import { readDrawingView, settleDrawing, type DrawingLayerState } from "../hooks/useDrawings";
import { useLatestCallback } from "../hooks/useLatestCallback";
import { usePathBuilder } from "../hooks/usePathBuilder";
import {
  draggedEnds,
  drawingLines,
  formatLevel,
  HANDLE_RADIUS,
  levelsBox,
  levelValue,
  toScreen,
} from "../math/drawings";
import type { Drawing, FibonacciLevelsProps, LiveChartPalette, TrendLineProps } from "../types";
import { ColoredTexts, type ColoredText } from "./ColoredTexts";

const FIBONACCI_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const FILL_OPACITY = 0.08;
/** Space (px) between a level's line and its label. */
const LABEL_GAP = 4;

interface DrawingChart extends DrawingLayerState {
  palette: LiveChartPalette;
  font: SkFont;
  formatValue: (value: number) => string;
}

const DrawingContext = createContext<DrawingChart | null>(null);

/** Hands the chart to the drawings among its children. */
export function DrawingLayer({
  layer,
  palette,
  font,
  formatValue,
  children,
}: Omit<DrawingChart, keyof DrawingLayerState> & { layer: DrawingLayerState; children: ReactNode }) {
  const chart = useMemo(
    () => ({ ...layer, palette, font, formatValue }),
    [layer, palette, font, formatValue],
  );
  return <DrawingContext.Provider value={chart}>{children}</DrawingContext.Provider>;
}

function useDrawingChart(): DrawingChart {
  const chart = useContext(DrawingContext);
  if (!chart) throw new Error("Drawings must be placed inside a LiveChart or LiveChartSeries.");
  return chart;
}

/** Registers a drawing and returns where it is on the canvas now, or `null`. */
function useDrawing(
  { from, to, onChange, extend = "none" }: TrendLineProps,
  levels: number[] | null,
) {
  const { scale, drag, setDrawing, removeDrawing } = useDrawingChart();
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
      from: toScreen(current.from, view),
      to: toScreen(current.to, view),
      ...drawingLines(current, { extend, levels }, view),
      box: levels?.length ? levelsBox(current, { extend, levels }, view) : null,
    };
  }, [scale, drag, id, ends, extend, levels]);

  const isEditable = onChange !== undefined;
  const emitChange = useLatestCallback((drawing: Drawing) => onChange?.(drawing));
  useLayoutEffect(() => {
    if (isEditable) setDrawing({ id, ends, extend, levels }, emitChange);
    else removeDrawing(id);
  }, [isEditable, id, ends, extend, levels, emitChange, setDrawing, removeDrawing]);
  useEffect(() => () => removeDrawing(id), [id, removeDrawing]);
  // After `shown` took over the new ends, so both reach the screen in one frame.
  useEffect(() => {
    scheduleOnUI(settleDrawing, drag, id);
  }, [ends, drag, id]);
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

function DrawingHandles({ shown, color }: { shown: Shown; color: string }) {
  const { palette } = useDrawingChart();
  const builder = usePathBuilder();
  const path = useDerivedValue(() => {
    const circles = builder.get();
    const current = shown.get();
    if (current) {
      circles.addCircle(current.from.x, current.from.y, HANDLE_RADIUS);
      circles.addCircle(current.to.x, current.to.y, HANDLE_RADIUS);
    }
    return circles.detach();
  }, [builder, shown]);
  return (
    <>
      <Path path={path} color={`rgb(${palette.bgRgb.join(",")})`} />
      <Path path={path} style="stroke" strokeWidth={1.5} color={color} />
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
  const { onChange, color, strokeWidth, opacity, intervals } = props;
  const { palette } = useDrawingChart();
  const shown = useDrawing(props, null);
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
 * Fibonacci retracement levels of the move from `from` to `to`. Behaves like
 * `TrendLine`, and dragging any level moves the whole drawing.
 */
export function FibonacciLevels({ levels = FIBONACCI_LEVELS, ...props }: FibonacciLevelsProps) {
  const { onChange, color, strokeWidth = 1, opacity, intervals } = props;
  const { palette, font, formatValue } = useDrawingChart();
  // By content, like the ends.
  const key = JSON.stringify(levels);
  const shownLevels = useMemo<number[]>(() => JSON.parse(key), [key]);
  const shown = useDrawing(props, shownLevels);
  const lineColor = color ?? palette.line;

  const box = useDerivedValue(
    () => shown.get()?.box ?? { x: 0, y: 0, width: 0, height: 0 },
    [shown],
  );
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
