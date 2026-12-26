import type { ChartPadding } from "../draw/line";
import type { Drawing, LiveChartPoint, SeriesConfig, TrendLineProps } from "../types";
import { toChartTime, toRealTime, type ClosedHours } from "./closedHours";
import { pickCandleAtTime } from "./pickCandle";
import { formatIndexed, formatPercent, fractionToPrice, isUsableBase, priceToFraction, toAxisUnits } from "./priceScale";
import { seriesCandleWidth } from "./seriesCandles";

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

export interface ScreenRect extends ScreenPoint {
  width: number;
  height: number;
}

/** What a drawing looks like, besides where its two ends are. */
export type DrawingShape =
  | { kind: "trend"; extend: Extend }
  | { kind: "fibonacci"; extend: Extend; levels: number[] }
  /** Across the whole plot at the value of `to`. `from` and both times don't count. */
  | { kind: "horizontal" }
  /** Between the two ends as opposite corners. */
  | { kind: "box" };

/** A drawing that listens to touches. Without `ends` it waits to be drawn. */
export interface TouchableDrawing {
  id: string;
  ends: Drawing | null;
  shape: DrawingShape;
  canDrag: boolean;
  canPress: boolean;
  /** Is told about a tap that hits no drawing. */
  canDeselect: boolean;
  /** An end jumps to a price close to it. */
  snap: boolean;
}

/** Prices that an end can jump to, as they are drawn: in chart time and the axis' units. */
export type SnapSource = Pick<
  SeriesConfig,
  "data" | "candles" | "liveCandle" | "candleWidth" | "visible"
>;

/** An end, or one of a box's other two corners: the time of one end, the value of the other. */
type HandlePart = keyof Drawing | "fromTo" | "toFrom";

const HANDLE_ENDS: Record<HandlePart, { time: keyof Drawing; value: keyof Drawing }> = {
  from: { time: "from", value: "from" },
  to: { time: "to", value: "to" },
  fromTo: { time: "from", value: "to" },
  toFrom: { time: "to", value: "from" },
};

/** What a finger holds on to. */
export interface DrawingGrab {
  id: string;
  kind: DrawingShape["kind"];
  /** Short travel can still become a tap. */
  canPress: boolean;
  snap: boolean;
  part: HandlePart | "line";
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
  /** The price the held end jumped to. It stays there, in time too, until the finger moves away. */
  snapped: LiveChartPoint | null;
  /** Where it was let go, held until the app's answer arrives. */
  dropped: Drawing | null;
  /** Which drop that is, counted from 1. */
  drop: number;
}

export const HANDLE_RADIUS = 5;
/** Touch radius (px) of a handle, and reach (px) around a line. */
const HANDLE_REACH = 22;
const LINE_REACH = 14;
/** Distance (px) at which a tap still hits a drawing. It holds up no scroll, so lines get the full reach too. */
const TAP_REACH = 22;
/** Of drawings this close (px) to a tap, the one on top wins. */
const TAP_OVERLAP = 4;
/** A new drawing shorter than this (px) was not meant as one. */
const MIN_LENGTH_PX = 10;
/** Distance (px) at which an end jumps to a price. */
const SNAP_REACH = 12;
/** How far (px) past the middle between two prices an end changes over, so that it doesn't flicker there. */
const SNAP_HOLD = 3;
/** Points looked at to each side of an end: enough unless many of them share a pixel. */
const SNAP_POINTS = 100;
/** How far (px) past the plot a box may go, so that an edge out there is not seen. */
const BOX_MARGIN = 20;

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

/** Where on the canvas the finger puts an end or corner that it holds. */
function heldEnd(
  { kind, offset, finger }: DrawingGrab,
  part: HandlePart,
  view: DrawingView,
): ScreenPoint {
  "worklet";
  const { time, value } = HANDLE_ENDS[part];
  // A horizontal line has no time of its own.
  const x = kind === "horizontal" ? finger.x : finger.x + offset[time].x;
  return clampToPlot({ x, y: finger.y + offset[value].y }, view);
}

/**
 * The price that the held end jumps to, or `null`. On candles that is one of the four
 * prices of the candle at the end, at the middle of the candle, where its wick is. On a
 * line it is the closest point. A drawing held by a line moves as a whole and doesn't jump.
 */
export function snapHeldEnd(
  grab: DrawingGrab,
  snapped: LiveChartPoint | null,
  sources: SnapSource[],
  view: DrawingView,
): LiveChartPoint | null {
  "worklet";
  if (!grab.snap || grab.part === "line") return null;
  const { left, right, top, bottom, start, pxPerSecond, min, max, isLog, closed } = view;
  let { x, y } = heldEnd(grab, grab.part, view);
  if (snapped) {
    const last = toScreen(snapped, view);
    const pull = Math.min(1, SNAP_HOLD / Math.max(1, Math.hypot(last.x - x, last.y - y)));
    x += (last.x - x) * pull;
    y += (last.y - y) * pull;
  }
  const time = start + (x - left) / pxPerSecond;
  let reach = SNAP_REACH;
  let closest = null as LiveChartPoint | null;
  const consider = (point: LiveChartPoint, dx: number) => {
    const pointY = top + priceToFraction(point.value, min, max, isLog) * (bottom - top);
    const distance = Math.hypot(dx, pointY - y);
    if (!(distance < reach) || pointY < top || pointY > bottom) return;
    reach = distance;
    closest = point;
  };
  for (const source of sources) {
    if (source.visible === false) continue;
    const { data, candles, liveCandle } = source;
    if (candles) {
      const width = seriesCandleWidth(source);
      const candle = pickCandleAtTime(candles, liveCandle ?? null, time, width);
      if (!candle) continue;
      // The newest candle can have its middle past the plot.
      const end = start + (right - left) / pxPerSecond;
      const middle = Math.max(start, Math.min(end, candle.time + width / 2));
      for (const value of [candle.open, candle.high, candle.low, candle.close]) {
        consider({ time: middle, value }, 0);
      }
      continue;
    }
    let after = 0;
    let end = data.length;
    while (after < end) {
      const mid = (after + end) >> 1;
      if (data[mid].time < time) after = mid + 1;
      else end = mid;
    }
    for (const step of [-1, 1]) {
      const first = step < 0 ? after - 1 : after;
      for (let i = first; Math.abs(i - first) < SNAP_POINTS && data[i]; i += step) {
        const dx = (data[i].time - time) * pxPerSecond;
        if (Math.abs(dx) >= reach) break;
        if (x + dx >= left && x + dx <= right) consider(data[i], dx);
      }
    }
  }
  return closest && { time: toRealTime(closed, closest.time), value: closest.value };
}

/** Where the finger puts the drawing's ends. */
export function draggedEnds(drag: Omit<DrawingDrag, "drop">, view: DrawingView): Drawing {
  "worklet";
  const { part, ends, offset, finger, dropped, snapped } = drag;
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
  const { time, value } = HANDLE_ENDS[part];
  const held = snapped ?? toDrawingPoint(heldEnd(drag, part, view), view);
  const moved = { ...ends };
  moved[time] = { ...moved[time], time: held.time };
  moved[value] = { ...moved[value], value: held.value };
  return moved;
}

/** Whether a new drawing is so small that it was a slip of the finger, which came down at `start`. */
export function isTooShort(
  { kind, isNew, snap, finger }: DrawingDrag,
  start: ScreenPoint,
  ends: Drawing,
  view: DrawingView,
): boolean {
  "worklet";
  if (!isNew || kind === "horizontal") return false;
  // Ends that jump can be far apart after a slip.
  if (snap && Math.hypot(finger.x - start.x, finger.y - start.y) < MIN_LENGTH_PX) return true;
  const from = toScreen(ends.from, view);
  const to = toScreen(ends.to, view);
  return Math.hypot(to.x - from.x, to.y - from.y) < MIN_LENGTH_PX;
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

/** The lines of a drawing that are on the plot, levels in the order they were given. */
export function drawingLines(
  ends: Drawing,
  shape: DrawingShape,
  view: DrawingView,
): { trend: ScreenLine | null; levels: (ScreenLine & { level: number })[] } {
  "worklet";
  const from = toScreen(ends.from, view);
  const to = toScreen(ends.to, view);
  if (shape.kind === "box") return { trend: null, levels: [] };
  if (shape.kind === "horizontal") {
    const { left, right } = view;
    return { trend: visibleLine({ x: left, y: to.y }, { x: right, y: to.y }, "none", view), levels: [] };
  }
  const { extend } = shape;
  if (shape.kind === "trend") return { trend: visibleLine(from, to, extend, view), levels: [] };
  const lines: (ScreenLine & { level: number })[] = [];
  for (const level of shape.levels) {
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

/** The lines a finger can take a drawing by. A box has only its edges: touches inside go to the chart. */
function grabLines(ends: Drawing, shape: DrawingShape, view: DrawingView): ScreenLine[] {
  "worklet";
  if (shape.kind !== "box") {
    const { trend, levels } = drawingLines(ends, shape, view);
    return trend ? [trend, ...levels] : levels;
  }
  const from = toScreen(ends.from, view);
  const to = toScreen(ends.to, view);
  const corners = [from, { x: to.x, y: from.y }, to, { x: from.x, y: to.y }];
  const edges: ScreenLine[] = [];
  corners.forEach((corner, i) => {
    const edge = visibleLine(corner, corners[(i + 1) % 4], "none", view);
    if (edge) edges.push(edge);
  });
  return edges;
}

/** Where a drawing's handles are, on the plot or not. */
export function drawingHandles(
  ends: Drawing,
  { kind }: DrawingShape,
  view: DrawingView,
): (ScreenPoint & { part: HandlePart })[] {
  "worklet";
  const from = toScreen(ends.from, view);
  const to = toScreen(ends.to, view);
  if (kind === "horizontal") return [{ part: "to", x: (view.left + view.right) / 2, y: to.y }];
  const handles: (ScreenPoint & { part: HandlePart })[] = [
    { part: "from", ...from },
    { part: "to", ...to },
  ];
  if (kind === "box") {
    handles.push({ part: "fromTo", x: from.x, y: to.y }, { part: "toFrom", x: to.x, y: from.y });
  }
  return handles;
}

/** The area the levels span, cut off at the plot's edges. */
export function levelsBox(
  ends: Drawing,
  { extend, levels }: Extract<DrawingShape, { kind: "fibonacci" }>,
  view: DrawingView,
): ScreenRect {
  "worklet";
  const { left, right } = view;
  const at = (time: number, level: number) =>
    clampToPlot(toScreen({ time, value: levelValue(ends, level) }, view), view);
  const a = at(ends.from.time, Math.min(...levels));
  const b = at(ends.to.time, Math.max(...levels));
  const x = extend === "both" ? left : Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: (extend === "none" ? Math.max(a.x, b.x) : right) - x,
    height: Math.max(a.y, b.y) - y,
  };
}

/** The area between the two ends. Far off the plot it stops, which keeps a dashed edge short. */
export function cornersBox(ends: Drawing, view: DrawingView): ScreenRect {
  "worklet";
  const area = {
    ...view,
    left: view.left - BOX_MARGIN,
    right: view.right + BOX_MARGIN,
    top: view.top - BOX_MARGIN,
    bottom: view.bottom + BOX_MARGIN,
  };
  const a = clampToPlot(toScreen(ends.from, view), area);
  const b = clampToPlot(toScreen(ends.to, view), area);
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

/** Baseline of a label above `y`, or below it when the plot has no room above. */
export function labelBaseline(y: number, size: number, gap: number, { top }: DrawingView): number {
  "worklet";
  return y - gap - size >= top ? y - gap : Math.max(y, top) + gap + size;
}

/** Where a box's label goes: centered over the part on the plot. `null` when there is none. */
export function boxLabelPlace(
  { x, y, width, height }: ScreenRect,
  textWidth: number,
  size: number,
  gap: number,
  view: DrawingView,
): ScreenPoint | null {
  "worklet";
  const { left, right, top, bottom } = view;
  if (x > right || x + width < left || y > bottom || y + height < top) return null;
  const middle = (Math.max(x, left) + Math.min(x + width, right)) / 2;
  return {
    x: Math.max(left + gap, Math.min(right - gap - textWidth, middle - textWidth / 2)),
    y: labelBaseline(y, size, gap, view),
  };
}

const TIME_UNITS: [seconds: number, name: string][] = [[86400, "d"], [3600, "h"], [60, "m"], [1, "s"]];

/** The two largest units of a time span: `2d 4h`, `5m 30s`, `-1h`. */
export function formatSpan(seconds: number): string {
  "worklet";
  let rest = Math.round(Math.abs(seconds));
  const parts: string[] = [];
  for (const [size, name] of TIME_UNITS) {
    const count = Math.floor(rest / size);
    rest -= count * size;
    if (count > 0) parts.push(`${count}${name}`);
    // The unit after the largest is the last, also when there is none of it.
    else if (parts.length > 0) break;
    if (parts.length === 2) break;
  }
  if (parts.length === 0) return "0s";
  return (seconds < 0 ? "-" : "") + parts.join(" ");
}

/**
 * What a measurement says, from `from` to `to`. On an axis that is in percent or index
 * points already (`isRebased`), the change is in points: a percentage of those would mean nothing.
 */
export function measureText(
  { from, to }: Drawing,
  formatValue: (value: number) => string,
  isRebased: boolean,
): string {
  "worklet";
  const change = to.value - from.value;
  const sign = change > 0 ? "+" : change < 0 ? "-" : "";
  const size = Math.abs(change);
  const span = formatSpan(to.time - from.time);
  if (isRebased) return `${sign}${formatIndexed(size)} pts · ${span}`;
  const percent = isUsableBase(from.value)
    ? ` (${formatPercent(toAxisUnits(to.value, from.value, "percentage"))})`
    : "";
  return `${sign}${formatValue(size)}${percent} · ${span}`;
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
  drawings: TouchableDrawing[],
  finger: ScreenPoint,
  view: DrawingView,
): DrawingGrab | null {
  "worklet";
  const isFingerOnPlot = isOnPlot(finger, view);
  if (isFingerOnPlot) {
    for (const { id, ends, shape, canDrag, snap } of drawings) {
      if (ends || !canDrag) continue;
      const point = toDrawingPoint(finger, view);
      const none = { x: 0, y: 0 };
      return {
        id,
        kind: shape.kind,
        // It waits for a drag, so a tap does nothing.
        canPress: false,
        snap,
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
  for (const { id, ends, shape, canDrag, canPress, snap } of drawings) {
    if (!ends || !canDrag) continue;
    const from = toScreen(ends.from, view);
    const to = toScreen(ends.to, view);
    const offset = {
      from: { x: from.x - finger.x, y: from.y - finger.y },
      to: { x: to.x - finger.x, y: to.y - finger.y },
    };
    const grab = { id, kind: shape.kind, canPress, snap, ends, offset, finger, isNew: false };
    for (const spot of drawingHandles(ends, shape, view)) {
      const distance = Math.hypot(spot.x - finger.x, spot.y - finger.y);
      // One left right at the edge can end up just past it.
      if (distance > handleReach || !isOnPlot(spot, view, HANDLE_RADIUS)) continue;
      handleReach = distance;
      handle = { ...grab, part: spot.part };
    }
    if (!isFingerOnPlot) continue;
    for (const candidate of grabLines(ends, shape, view)) {
      const distance = distanceToLine(finger, candidate);
      if (distance > lineReach) continue;
      lineReach = distance;
      // Held by its value alone, a horizontal line can't be left just off the plot.
      line = { ...grab, part: shape.kind === "horizontal" ? "to" : "line" };
    }
  }
  return handle ?? line;
}

/** The drawing a tap picks, or `null`: the closest within reach. It can be one that is locked. */
export function pressedDrawing(
  drawings: TouchableDrawing[],
  finger: ScreenPoint,
  view: DrawingView,
): string | null {
  "worklet";
  let pressed: string | null = null;
  let reach = TAP_REACH;
  for (const { id, ends, shape, canPress } of drawings) {
    if (!ends || !canPress) continue;
    const distances = grabLines(ends, shape, view).map((line) => distanceToLine(finger, line));
    for (const spot of drawingHandles(ends, shape, view)) {
      if (isOnPlot(spot, view, HANDLE_RADIUS)) {
        distances.push(Math.hypot(spot.x - finger.x, spot.y - finger.y));
      }
    }
    const distance = Math.max(TAP_OVERLAP, Math.min(...distances));
    if (distance > reach) continue;
    reach = distance;
    pressed = id;
  }
  return pressed;
}

/** What a tap that hits no drawing is for, instead of an id. */
export const NO_DRAWING = "none";

/**
 * Who hears of a tap: a drawing, {@link NO_DRAWING} when one is selected and none was hit,
 * or `null` when it is the chart's. While a drawing waits for its first drag, taps do nothing.
 */
export function drawingTapTarget(
  drawings: TouchableDrawing[],
  finger: ScreenPoint,
  view: DrawingView,
): string | null {
  "worklet";
  if (drawings.some(({ ends, canDrag }) => !ends && canDrag)) return null;
  const isAnySelected = drawings.some(({ canDeselect }) => canDeselect);
  return pressedDrawing(drawings, finger, view) ?? (isAnySelected ? NO_DRAWING : null);
}
