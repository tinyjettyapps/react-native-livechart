import type {
  CandlePoint,
  ChartGap,
  ClosedHoursSpan,
  LiveChartPoint,
  Marker,
} from "../types";

/**
 * Two clocks: *real* time is what the app passes in and gets back, *chart* time
 * is real time minus the closed seconds before it. The engine, the paths and the
 * gestures only ever see chart time. A `null` timeline leaves times alone.
 */
export interface ClosedHours {
  /** Real start of each span, ascending. Spans never touch or overlap. */
  from: number[];
  /** Real end of each span: when trading resumes. */
  to: number[];
  /** Chart time of each span, start and end alike: the seam. */
  seam: number[];
}

/** Sort and merge the app's spans; `null` when none is usable. */
export function normalizeClosedHours(
  spans: ClosedHoursSpan[] | undefined,
): ClosedHours | null {
  const sorted = (spans ?? [])
    .filter(
      ({ from, to }) =>
        Number.isFinite(from) && Number.isFinite(to) && to > from,
    )
    .sort((a, b) => a.from - b.from);
  if (sorted.length === 0) return null;
  const closed: ClosedHours = { from: [], to: [], seam: [] };
  for (const span of sorted) {
    const last = closed.to.length - 1;
    if (last >= 0 && span.from <= closed.to[last]) {
      closed.to[last] = Math.max(closed.to[last], span.to);
    } else {
      closed.from.push(span.from);
      closed.to.push(span.to);
    }
  }
  let closedBefore = 0;
  for (let i = 0; i < closed.from.length; i++) {
    closed.seam.push(closed.from[i] - closedBefore);
    closedBefore += closed.to[i] - closed.from[i];
  }
  return closed;
}

/** Index of the last entry at or below `value`, or -1. */
function lastAtOrBelow(sorted: number[], value: number): number {
  "worklet";
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** Real → chart. Every time inside a closed span lands on its seam. */
export function toChartTime(closed: ClosedHours | null, time: number): number {
  "worklet";
  if (closed === null) return time;
  const i = lastAtOrBelow(closed.from, time);
  if (i < 0) return time;
  return closed.seam[i] + Math.max(0, time - closed.to[i]);
}

/** Chart → real. A seam reads as the next session's open. */
export function toRealTime(closed: ClosedHours | null, time: number): number {
  "worklet";
  if (closed === null) return time;
  const i = lastAtOrBelow(closed.seam, time);
  return i < 0 ? time : closed.to[i] + (time - closed.seam[i]);
}

/** When the span holding `time` ends, or `null` while trading is open. */
export function closedUntil(
  closed: ClosedHours | null,
  time: number,
): number | null {
  "worklet";
  if (closed === null) return null;
  const i = lastAtOrBelow(closed.from, time);
  return i >= 0 && time < closed.to[i] ? closed.to[i] : null;
}

/** The first open after `time`, or `null` past the last span. */
export function nextOpen(closed: ClosedHours, time: number): number | null {
  return closed.to[lastAtOrBelow(closed.to, time) + 1] ?? null;
}

/** A history in chart time, plus what it takes to update it in place. */
export interface ChartHistory<T extends LiveChartPoint | CandlePoint> {
  /** The history itself: items that fall inside a closed span are left out. */
  open: T[];
  /** Per source item: its real time, and its converted copy (`null` = left out). */
  times: number[];
  items: (T | null)[];
}

export function makeChartHistory<
  T extends LiveChartPoint | CandlePoint,
>(): ChartHistory<T> {
  "worklet";
  return { open: [], times: [], items: [] };
}

function convertItem<T extends LiveChartPoint | CandlePoint>(
  item: T,
  closed: ClosedHours,
  candle: boolean,
): T | null {
  "worklet";
  const opens = closedUntil(closed, item.time);
  // A closing print sits exactly on the close and stays. A candle there covers
  // closed time, and would cover the next session's first candle.
  if (
    opens !== null &&
    (candle || closed.from[lastAtOrBelow(closed.from, item.time)] !== item.time)
  )
    return null;
  const time = toChartTime(closed, item.time);
  return candle
    ? { ...item, time }
    : ({ time, value: (item as LiveChartPoint).value } as T);
}

/**
 * Bring `history` up to date with `source` and return it. Apps edit their arrays
 * in place, so neither identity nor length can show that an item is unchanged:
 * every item is compared, and only what follows the first difference is
 * converted. A front trim moves the old copy along instead of starting over.
 */
export function updateChartHistory<T extends LiveChartPoint | CandlePoint>(
  history: ChartHistory<T>,
  source: T[],
  closed: ClosedHours,
  candle: boolean,
): ChartHistory<T> {
  "worklet";
  const { open, times, items } = history;
  if (source.length > 0 && times.length > 0 && times[0] < source[0].time) {
    const trimmed = lastAtOrBelow(times, source[0].time);
    let left = 0;
    for (let i = 0; i < trimmed; i++) if (items[i] !== null) left++;
    times.splice(0, trimmed);
    items.splice(0, trimmed);
    open.splice(0, left);
  }

  const shared = Math.min(times.length, source.length);
  let same = 0;
  let kept = 0;
  for (; same < shared; same++) {
    const next = source[same];
    if (next.time !== times[same]) break;
    const item = items[same];
    if (item === null) continue;
    if (candle) {
      const a = item as CandlePoint;
      const b = next as CandlePoint;
      if (
        a.close !== b.close ||
        a.high !== b.high ||
        a.low !== b.low ||
        a.open !== b.open ||
        a.volume !== b.volume
      )
        break;
    } else if (
      (item as LiveChartPoint).value !== (next as LiveChartPoint).value
    )
      break;
    kept++;
  }
  times.length = same;
  items.length = same;
  open.length = kept;
  for (let i = same; i < source.length; i++) {
    const item = convertItem(source[i], closed, candle);
    times.push(source[i].time);
    items.push(item);
    if (item !== null) open.push(item);
  }
  return history;
}

/** The forming candle in chart time; none while its bucket is closed. */
export function toChartCandle(
  closed: ClosedHours,
  candle: CandlePoint | null,
): CandlePoint | null {
  "worklet";
  return candle === null ? null : convertItem(candle, closed, true);
}

export function toRealCandle<T extends CandlePoint | null | undefined>(
  closed: ClosedHours,
  candle: T,
): T {
  "worklet";
  return candle ? { ...candle, time: toRealTime(closed, candle.time) } : candle;
}

/** A marker keeps its own time: overnight ones all share a seam. */
type ChartMarker = Marker & { realTime: number };

export function toChartMarkers(
  closed: ClosedHours,
  markers: Marker[],
): Marker[] {
  "worklet";
  return markers.map(
    (marker): ChartMarker => ({
      ...marker,
      time: toChartTime(closed, marker.time),
      realTime: marker.time,
    }),
  );
}

export function toRealMarker(marker: Marker): Marker {
  "worklet";
  const real: Partial<ChartMarker> & Marker = { ...marker };
  real.time = (marker as ChartMarker).realTime;
  delete real.realTime;
  return real;
}

/** A range in chart time, or `null` when all of it is closed. */
export function toChartSpan<T extends { from?: number; to?: number }>(
  closed: ClosedHours,
  span: T,
): T | null {
  const from =
    span.from === undefined ? undefined : toChartTime(closed, span.from);
  const to = span.to === undefined ? undefined : toChartTime(closed, span.to);
  return from !== undefined && from === to ? null : { ...span, from, to };
}

/** The app's own gap for one the chart reports in chart time. */
export function toRealGap(
  closed: ClosedHours,
  gaps: ChartGap[],
  gap: ChartGap,
): ChartGap {
  "worklet";
  for (let i = 0; i < gaps.length; i++) {
    if (
      gaps[i].kind === gap.kind &&
      toChartTime(closed, gaps[i].from) === gap.from &&
      toChartTime(closed, gaps[i].to) === gap.to
    )
      return gaps[i];
  }
  return gap;
}

const MAX_TICKS = 30;

/**
 * Real times to label between two chart times: multiples of `interval`, stepping
 * over a closed span in one go. Once a session has no room for two of them,
 * sessions are labeled at their open instead. Which ticks exist never depends on
 * where the window starts, or labels would fade in and out while scrolling.
 */
export function closedHoursTicks(
  closed: ClosedHours,
  windowStart: number,
  windowEnd: number,
  interval: number,
  pxPerSecond: number,
  minGap: number,
): number[] {
  "worklet";
  const { seam } = closed;
  const ticks: number[] = [];
  const last = seam.length - 1;
  const session = last > 0 ? (seam[last] - seam[0]) / last : Infinity;
  if (interval * 2 > session) {
    let every = 1;
    while (every * session * pxPerSecond < minGap && every < last) every *= 2;
    const margin = every * session;
    let i = lastAtOrBelow(seam, windowStart - margin) + 1;
    i = Math.ceil(i / every) * every;
    for (
      ;
      i <= last && seam[i] <= windowEnd + margin && ticks.length < MAX_TICKS;
      i += every
    ) {
      ticks.push(closed.to[i]);
    }
    return ticks;
  }

  const openTick = (from: number): number => {
    let tick = Math.ceil(from / interval) * interval;
    let opens = closedUntil(closed, tick);
    while (opens !== null) {
      tick = Math.ceil(opens / interval) * interval;
      opens = closedUntil(closed, tick);
    }
    return tick;
  };
  const gap = Math.min(minGap, interval * pxPerSecond);
  let tick = openTick(toRealTime(closed, windowStart - interval));
  let at = toChartTime(closed, tick);
  while (at <= windowEnd + interval && ticks.length < MAX_TICKS) {
    const next = openTick(tick + interval);
    const nextAt = toChartTime(closed, next);
    // At a seam the new session's first label wins over the old one's last.
    if ((nextAt - at) * pxPerSecond >= gap) ticks.push(tick);
    tick = next;
    at = nextAt;
  }
  return ticks;
}
