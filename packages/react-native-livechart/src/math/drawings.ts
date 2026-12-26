import type { ChartPadding } from "../draw/line";
import type { Drawing, LiveChartPoint, TrendLineProps } from "../types";
import { toChartTime, toRealTime, type ClosedHours } from "./closedHours";
import { fractionToPrice, priceToFraction } from "./priceScale";

type Extend = NonNullable<TrendLineProps["extend"]>;

/** The visible part of the chart: enough to place a time and value on the canvas. */
export interface DrawingView {
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** Chart time at `left`. */
  start: number;
  pxPerSecond: number;
  min: number;
  max: number;
  isLog: boolean;
  closed: ClosedHours | null;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface ScreenLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** What a drawing looks like, besides where its two ends are. */
export interface DrawingShape {
  extend: Extend;
  /** Fibonacci levels. `null` for a trend line. */
  levels: number[] | null;
}

/** A drawing the user can change. Without `ends` it waits to be drawn. */
export interface EditableDrawing extends DrawingShape {
  id: string;
  ends: Drawing | null;
}

/** What a finger holds on to. */
export interface DrawingGrab {
  id: string;
  part: keyof Drawing | "line";
  /** Where both ends were when the finger came down. An end not held stays there. */
  ends: Drawing;
  /** Distance (px) from the finger to each end. */
  offset: Record<keyof Drawing, ScreenPoint>;
  finger: ScreenPoint;
  /** Being drawn for the first time. */
  isNew: boolean;
}

/** A grabbed drawing that is being moved. */
export interface DrawingDrag extends DrawingGrab {
  /** Where it was let go, held until the app's answer arrives. */
  dropped: Drawing | null;
  /** Which drop that is, counted from 1. */
  drop: number;
}

export const HANDLE_RADIUS = 5;
/** Touch radius (px) of a handle, and reach (px) around a line. */
const HANDLE_REACH = 22;
const LINE_REACH = 14;

/** `null` before the chart has a size and a range. */
export function drawingView(
  chart: {
    timestamp: number;
    displayWindow: number;
    displayMin: number;
    displayMax: number;
    canvasWidth: number;
    canvasHeight: number;
  },
  padding: ChartPadding,
  isLog: boolean,
  closed: ClosedHours | null,
): DrawingView | null {
  "worklet";
  const { timestamp, displayWindow, displayMin, displayMax } = chart;
  const { left, top } = padding;
  const right = chart.canvasWidth - padding.right;
  const bottom = chart.canvasHeight - padding.bottom;
  if (!(right > left && bottom > top && displayWindow > 0 && displayMax > displayMin)) return null;
  return {
    left,
    right,
    top,
    bottom,
    start: timestamp - displayWindow,
    pxPerSecond: (right - left) / displayWindow,
    min: displayMin,
    max: displayMax,
    isLog,
    closed,
  };
}

export function toScreen({ time, value }: LiveChartPoint, view: DrawingView): ScreenPoint {
  "worklet";
  const { left, top, bottom, start, pxPerSecond, min, max, isLog, closed } = view;
  return {
    x: left + (toChartTime(closed, time) - start) * pxPerSecond,
    y: top + priceToFraction(value, min, max, isLog) * (bottom - top),
  };
}

/** Inverse of {@link toScreen}. Not clamped: a drawing may reach off the plot. */
export function toDrawingPoint({ x, y }: ScreenPoint, view: DrawingView): LiveChartPoint {
  "worklet";
  const { left, top, bottom, start, pxPerSecond, min, max, isLog, closed } = view;
  return {
    time: toRealTime(closed, start + (x - left) / pxPerSecond),
    value: fractionToPrice((y - top) / (bottom - top), min, max, isLog),
  };
}

function clampToPlot({ x, y }: ScreenPoint, view: DrawingView): ScreenPoint {
  "worklet";
  return {
    x: Math.max(view.left, Math.min(view.right, x)),
    y: Math.max(view.top, Math.min(view.bottom, y)),
  };
}

/** Where the finger puts the drawing's ends. */
export function draggedEnds(
  { part, ends, offset, finger, dropped }: Omit<DrawingDrag, "drop">,
  view: DrawingView,
): Drawing {
  "worklet";
  if (dropped) return dropped;
  if (part === "line") {
    // Only the grabbed spot has to stay on the plot.
    const { x, y } = clampToPlot(finger, view);
    const { from, to } = offset;
    return {
      from: toDrawingPoint({ x: x + from.x, y: y + from.y }, view),
      to: toDrawingPoint({ x: x + to.x, y: y + to.y }, view),
    };
  }
  const { x, y } = offset[part];
  const held = toDrawingPoint(clampToPlot({ x: finger.x + x, y: finger.y + y }, view), view);
  return part === "from" ? { from: held, to: ends.to } : { from: ends.from, to: held };
}

/** The part of the line through `a` and `b` that is on the plot, or `null`. */
export function visibleLine(
  a: ScreenPoint,
  b: ScreenPoint,
  extend: Extend,
  view: DrawingView,
): ScreenLine | null {
  "worklet";
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  // Along the line, 0 is at `a` and 1 at `b`.
  let start = 0;
  let end = 1;
  if (dx !== 0 || dy !== 0) {
    if (extend === "both" || (extend === "right" && dx < 0)) start = -Infinity;
    if (extend === "both" || (extend === "right" && dx >= 0)) end = Infinity;
  }
  const sides = [
    [-dx, a.x - view.left],
    [dx, view.right - a.x],
    [-dy, a.y - view.top],
    [dy, view.bottom - a.y],
  ];
  for (const [toward, room] of sides) {
    if (toward === 0) {
      if (room < 0) return null;
    } else if (toward < 0) start = Math.max(start, room / toward);
    else end = Math.min(end, room / toward);
  }
  if (start > end) return null;
  return { x1: a.x + start * dx, y1: a.y + start * dy, x2: a.x + end * dx, y2: a.y + end * dy };
}

/** A level's value: 0 is at `to`, 1 at `from`, as a retracement of that move. */
export function levelValue({ from, to }: Drawing, level: number): number {
  "worklet";
  return to.value + (from.value - to.value) * level;
}

export function formatLevel(level: number): string {
  "worklet";
  return `${Number((level * 100).toFixed(2))}%`;
}

/** Every line of a drawing that is on the plot, levels in the order they were given. */
export function drawingLines(
  ends: Drawing,
  { extend, levels }: DrawingShape,
  view: DrawingView,
): { trend: ScreenLine | null; levels: (ScreenLine & { level: number })[] } {
  "worklet";
  const from = toScreen(ends.from, view);
  const to = toScreen(ends.to, view);
  if (!levels) return { trend: visibleLine(from, to, extend, view), levels: [] };
  const lines: (ScreenLine & { level: number })[] = [];
  for (const level of levels) {
    const { y } = toScreen({ time: ends.from.time, value: levelValue(ends, level) }, view);
    const line = visibleLine(
      { x: Math.min(from.x, to.x), y },
      { x: Math.max(from.x, to.x), y },
      extend,
      view,
    );
    if (line) lines.push({ ...line, level });
  }
  return { trend: visibleLine(from, to, "none", view), levels: lines };
}

/** The area the levels span, cut off at the plot's edges. */
export function levelsBox(ends: Drawing, { extend, levels }: DrawingShape, view: DrawingView) {
  "worklet";
  const { left, right } = view;
  const at = (time: number, level: number) =>
    clampToPlot(toScreen({ time, value: levelValue(ends, level) }, view), view);
  const all = levels ?? [];
  const a = at(ends.from.time, Math.min(...all));
  const b = at(ends.to.time, Math.max(...all));
  const x = extend === "both" ? left : Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: (extend === "none" ? Math.max(a.x, b.x) : right) - x,
    height: Math.max(a.y, b.y) - y,
  };
}

export function distanceToLine({ x, y }: ScreenPoint, { x1, y1, x2, y2 }: ScreenLine): number {
  "worklet";
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = dx * dx + dy * dy;
  const along = length > 0 ? ((x - x1) * dx + (y - y1) * dy) / length : 0;
  const t = Math.max(0, Math.min(1, along));
  return Math.hypot(x - x1 - t * dx, y - y1 - t * dy);
}

function isOnPlot({ x, y }: ScreenPoint, view: DrawingView, margin = 0): boolean {
  "worklet";
  return (
    x >= view.left - margin &&
    x <= view.right + margin &&
    y >= view.top - margin &&
    y <= view.bottom + margin
  );
}

/**
 * What a touch takes hold of, or `null`. A drawing waiting for its first drag takes
 * any touch on the plot. Otherwise the closest handle within reach wins, then the
 * closest line. Drawings on top win ties.
 */
export function grabDrawing(
  drawings: EditableDrawing[],
  finger: ScreenPoint,
  view: DrawingView,
): DrawingGrab | null {
  "worklet";
  const isFingerOnPlot = isOnPlot(finger, view);
  if (isFingerOnPlot) {
    for (const { id, ends } of drawings) {
      if (ends) continue;
      const point = toDrawingPoint(finger, view);
      const none = { x: 0, y: 0 };
      return {
        id,
        part: "to",
        ends: { from: point, to: point },
        offset: { from: none, to: none },
        finger,
        isNew: true,
      };
    }
  }
  let handle: DrawingGrab | null = null;
  let line: DrawingGrab | null = null;
  let handleReach = HANDLE_REACH;
  let lineReach = LINE_REACH;
  for (const drawing of drawings) {
    const { id, ends } = drawing;
    if (!ends) continue;
    const from = toScreen(ends.from, view);
    const to = toScreen(ends.to, view);
    const offset = {
      from: { x: from.x - finger.x, y: from.y - finger.y },
      to: { x: to.x - finger.x, y: to.y - finger.y },
    };
    for (const part of ["from", "to"] as const) {
      const distance = Math.hypot(offset[part].x, offset[part].y);
      // One left right at the edge can end up just past it.
      const isVisible = isOnPlot(part === "from" ? from : to, view, HANDLE_RADIUS);
      if (distance > handleReach || !isVisible) continue;
      handleReach = distance;
      handle = { id, part, ends, offset, finger, isNew: false };
    }
    if (!isFingerOnPlot) continue;
    const { trend, levels } = drawingLines(ends, drawing, view);
    for (const candidate of trend ? [trend, ...levels] : levels) {
      const distance = distanceToLine(finger, candidate);
      if (distance > lineReach) continue;
      lineReach = distance;
      line = { id, part: "line", ends, offset, finger, isNew: false };
    }
  }
  return handle ?? line;
}
