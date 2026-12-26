/**
 * The timed run behind the "Performance check" screen, as pure functions.
 *
 * Results are kept per minute: a phone that gets too hot slows itself down, which
 * shows as later minutes being worse than the first.
 */
import { createFrameStats, recordFrame, type FrameStats } from "./frameStats";

export const TEST_MINUTES = 5;
const MINUTE_MS = 60_000;
/** Mounting and first layout are not what this measures. */
const WARM_UP_MS = 3000;
/** Share of the first minute's rate the last one may lose before it counts as slower. */
const SLOWDOWN = 0.03;

export interface MinuteResult {
  frames: number;
  totalMs: number;
  worstMs: number;
  /** Screen refreshes that passed without a new frame. */
  missed: number;
}

export interface PerformanceTest {
  warmUpMs: number;
  minutes: MinuteResult[];
  /** Only used to detect the display's refresh rate. */
  recent: FrameStats;
}

export function createPerformanceTest(): PerformanceTest {
  return { warmUpMs: 0, minutes: [], recent: createFrameStats(1000) };
}

/** Adds one frame. Returns whether the test is over. */
export function recordTestFrame(test: PerformanceTest, deltaMs: number): boolean {
  "worklet";
  recordFrame(test.recent, deltaMs);
  if (test.warmUpMs < WARM_UP_MS) {
    test.warmUpMs += deltaMs;
    return false;
  }
  let minute = test.minutes[test.minutes.length - 1];
  if (!minute || minute.totalMs >= MINUTE_MS) {
    if (test.minutes.length === TEST_MINUTES) return true;
    minute = { frames: 0, totalMs: 0, worstMs: 0, missed: 0 };
    test.minutes.push(minute);
  }
  minute.frames += 1;
  minute.totalMs += deltaMs;
  minute.worstMs = Math.max(minute.worstMs, deltaMs);
  minute.missed += Math.max(0, Math.round(deltaMs / test.recent.refreshMs) - 1);
  return test.minutes.length === TEST_MINUTES && minute.totalMs >= MINUTE_MS;
}

export function minuteFps({ frames, totalMs }: MinuteResult): number {
  "worklet";
  return totalMs > 0 ? (frames * 1000) / totalMs : 0;
}

export function formatProgress(test: PerformanceTest): string {
  "worklet";
  const minute = test.minutes[test.minutes.length - 1];
  if (!minute) return "Warming up…";
  const total = Math.floor(((test.minutes.length - 1) * MINUTE_MS + minute.totalMs) / 1000);
  const seconds = `${total % 60}`.padStart(2, "0");
  return `${Math.floor(total / 60)}:${seconds} of ${TEST_MINUTES}:00 · ${minuteFps(minute).toFixed(1)} fps this minute`;
}

export function formatMinute(result: MinuteResult): string {
  const share = (100 * result.missed) / (result.frames + result.missed);
  return `${minuteFps(result).toFixed(1)} fps · ${share.toFixed(1)}% missed · worst ${result.worstMs.toFixed(0)} ms`;
}

/** What the numbers say, in one sentence. */
export function verdict({ minutes }: Pick<PerformanceTest, "minutes">): string {
  const first = minuteFps(minutes[0]);
  const last = minuteFps(minutes[minutes.length - 1]);
  if (minutes.length < TEST_MINUTES) return "Stopped early, so this says nothing about heat.";
  const lost = 1 - last / first;
  return lost > SLOWDOWN
    ? `The last minute was ${(lost * 100).toFixed(0)}% slower than the first. The phone may be getting hot.`
    : "The last minute was as fast as the first.";
}
