import {
  closedUntil,
  lastAtOrBelow,
  toChartTime,
  toRealTime,
  type ClosedHours,
} from "./closedHours";

const HOUR = 3600;
const DAY = 24 * HOUR;
/** Up to here a clock time says enough. Wider windows step through hours, days and months. */
export const CLOCK_WINDOW = 2 * HOUR;
/** Labels a time axis can show at once. */
export const MAX_TIME_LABELS = 10;
const MAX_TICKS = 30;

/** In seconds. Steps of a month or more are as long as the shortest one there is. */
const CALENDAR_STEPS = [0.5, 1, 2, 3, 4, 6, 12].map((hours) => hours * HOUR).concat(
  [1, 2, 3, 5, 7, 14, 28, 59, 90, 181, 365, 730, 1826, 3652].map((days) => days * DAY),
);

/** What a tick starts, and so what its label says. */
export const TICK_CLOCK = 0;
export const TICK_DAY = 1;
export const TICK_MONTH = 2;
export const TICK_YEAR = 3;

export interface TimeTick {
  time: number;
  /** One of the `TICK_` values, by how it differs from the tick before it. */
  starts: number;
}

/** Ticks, and the chart times between which a window can move and keep them. */
export interface TimeTicks {
  ticks: TimeTick[];
  from: number;
  to: number;
}

/** Pick a nice time interval in seconds for windows of up to {@link CLOCK_WINDOW}. */
export function niceTimeInterval(windowSecs: number): number {
  "worklet";
  if (windowSecs <= 15) return 2;
  if (windowSecs <= 30) return 5;
  if (windowSecs <= 60) return 10;
  if (windowSecs <= 120) return 15;
  if (windowSecs <= 300) return 30;
  if (windowSecs <= 600) return 60;
  if (windowSecs <= 1800) return 300;
  if (windowSecs <= 3600) return 600;
  return 1800;
}

/** Trading seconds from one open to the next, on average. */
function sessionSeconds(closed: ClosedHours | null): number {
  "worklet";
  if (closed === null || closed.seam.length < 2) return Infinity;
  const { seam } = closed;
  return (seam[seam.length - 1] - seam[0]) / (seam.length - 1);
}

/** Whether a step of days counts sessions: each has its open, and most have no midnight. */
function countsSessions(step: number, closed: ClosedHours | null): boolean {
  "worklet";
  return step >= DAY && step < 28 * DAY && sessionSeconds(closed) < DAY;
}

/** How much of the time axis a step takes: closed hours take none. */
function stepSeconds(step: number, closed: ClosedHours | null): number {
  "worklet";
  if (countsSessions(step, closed)) return (step / DAY) * sessionSeconds(closed);
  if (closed === null || step <= DAY || closed.seam.length < 2) return step;
  const { seam, to } = closed;
  const last = seam.length - 1;
  return (step * (seam[last] - seam[0])) / (to[last] - to[0]);
}

/** The step between time labels, in seconds. Depends on nothing that scrolls. */
export function timeStep(
  windowSecs: number,
  plotWidth: number,
  minGap: number,
  closed: ClosedHours | null,
): number {
  "worklet";
  const pxPerSecond = plotWidth / windowSecs;
  if (windowSecs <= CLOCK_WINDOW) {
    let interval = niceTimeInterval(windowSecs);
    while (interval * pxPerSecond < minGap && interval < windowSecs) interval *= 2;
    if (interval * 2 <= sessionSeconds(closed)) return interval;
  }
  const gap = Math.max(minGap, plotWidth / MAX_TIME_LABELS);
  const session = sessionSeconds(closed);
  for (let i = 0; i < CALENDAR_STEPS.length; i++) {
    const step = CALENDAR_STEPS[i];
    // Once a session has no room for two labels, each gets one at its open.
    if (step < DAY && step * 2 > session) continue;
    if (stepSeconds(step, closed) * pxPerSecond >= gap) return step;
  }
  return CALENDAR_STEPS[CALENDAR_STEPS.length - 1];
}

/**
 * The first round time after `time`, in the phone's time zone. Hours count from
 * midnight, days from the first of the month and months from January, so clock
 * changes and months of any length keep their borders.
 */
export function nextTimeTick(time: number, step: number): number {
  "worklet";
  if (step % HOUR !== 0) return (Math.floor(time / step) + 1) * step;
  const date = new Date(time * 1000);
  const year = date.getFullYear();
  const month = date.getMonth();
  const day = date.getDate();
  if (step < DAY) {
    const hours = step / HOUR;
    for (let hour = (Math.floor(date.getHours() / hours) + 1) * hours; hour < 24; hour += hours) {
      const next = new Date(year, month, day, hour);
      // An hour that a clock change skips has no label.
      if (next.getHours() === hour) return next.getTime() / 1000;
    }
    return new Date(year, month, day + 1).getTime() / 1000;
  }
  const days = step / DAY;
  if (days < 28) {
    const next = (Math.floor((day - 1) / days) + 1) * days + 1;
    const monthLength = new Date(year, month + 1, 0).getDate();
    // The first of a month always has a label, and the last one before it leaves it room.
    return new Date(year, month, next + days > monthLength + 1 ? monthLength + 1 : next).getTime() / 1000;
  }
  const months = Math.round(days / 30.44);
  const next = (Math.floor((year * 12 + month) / months) + 1) * months;
  return new Date(year, next - year * 12).getTime() / 1000;
}

/** {@link nextTimeTick}, but never while trading is closed. */
function nextOpenTick(closed: ClosedHours | null, time: number, step: number): number {
  "worklet";
  let tick = nextTimeTick(time, step);
  if (closed === null || tick <= closed.from[0]) return tick;
  if (countsSessions(step, closed)) {
    const { to } = closed;
    const every = step / DAY;
    const next = Math.ceil((lastAtOrBelow(to, time) + 1) / every) * every;
    return next < to.length ? to[next] : nextTimeTick(Math.max(time, to[to.length - 1]), step);
  }
  let opens = closedUntil(closed, tick);
  while (opens !== null) {
    if (step >= DAY) return opens;
    tick = Math.max(nextTimeTick(tick, step), nextTimeTick(opens - 1, step));
    opens = closedUntil(closed, tick);
  }
  return tick;
}

function tickStarts(time: number, before: number): number {
  "worklet";
  const a = new Date(before * 1000);
  const b = new Date(time * 1000);
  if (a.getFullYear() !== b.getFullYear()) return TICK_YEAR;
  if (a.getMonth() !== b.getMonth()) return TICK_MONTH;
  return a.getDate() === b.getDate() ? TICK_CLOCK : TICK_DAY;
}

/**
 * Real times to label between two chart times, and one past either end. Which ticks
 * exist never depends on where the window starts, or labels would fade in and out
 * while scrolling.
 */
export function timeTicks(
  closed: ClosedHours | null,
  windowStart: number,
  windowEnd: number,
  step: number,
  /** Next to closed hours, ticks closer than this lose the earlier one. */
  minSeconds: number,
): TimeTicks {
  "worklet";
  const stepWidth = stepSeconds(step, closed);
  const minWidth = Math.min(minSeconds, stepWidth * 0.999);
  const ticks: TimeTick[] = [];
  let from = windowStart;
  let time = nextOpenTick(closed, toRealTime(closed, windowStart - 4 * stepWidth), step);
  let at = toChartTime(closed, time);
  let before: number | null = null;
  while (ticks.length < MAX_TICKS) {
    const next = nextOpenTick(closed, time, step);
    // A time that is no date has no next tick, and would keep this going forever.
    if (!(next > time)) break;
    const nextAt = toChartTime(closed, next);
    // At a seam the new session's first label wins over the old one's last.
    if (closed === null || nextAt - at >= minWidth) {
      if (nextAt > windowStart && before !== null) {
        if (ticks.length === 0) from = Math.min(from, at);
        ticks.push({ time, starts: tickStarts(time, before) });
      }
      before = time;
      if (at >= windowEnd) break;
    }
    time = next;
    at = nextAt;
  }
  return { ticks, from, to: at };
}
