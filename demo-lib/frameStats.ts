/**
 * Pure frame statistics for the on-screen frame meter (`FrameMeter.tsx`).
 *
 * Every function is a worklet so the meter can run it on the UI thread. State is
 * one plain object mutated in place; nothing here touches React or Reanimated.
 *
 * "Dropped" is counted against the display's refresh interval, which React Native
 * does not report, so it is inferred from the frames themselves: 60 Hz is assumed
 * until a faster rate shows up in several consecutive frames. A 90/120 Hz display
 * that never once runs at full rate therefore reads as 60 Hz, which is why the
 * readout prints the rate it is measuring against.
 */

/** Rates above the 60 Hz default that the meter can detect. */
const FAST_RATES = [90, 120, 144];
/** How far a frame may stray from a rate's interval and still count as that rate. */
const RATE_TOLERANCE = 0.08;
/** Consecutive frames at one faster rate before it is believed. */
const RATE_SAMPLES = 5;

export interface FrameStats {
  /** Length of the rolling window in ms. */
  windowMs: number;
  /** Frame times inside the window, oldest first. */
  deltas: number[];
  /** Sum of `deltas`. */
  totalMs: number;
  /** Detected display refresh interval in ms. */
  refreshMs: number;
  /** Faster rate the latest frames match, or 0. */
  candidateHz: number;
  /** How many consecutive frames matched `candidateHz`. */
  candidateRun: number;
}

export interface FrameSummary {
  frames: number;
  avgFps: number;
  worstMs: number;
  /** Refreshes the window's frames missed. */
  dropped: number;
  refreshHz: number;
}

export function createFrameStats(windowMs = 5000): FrameStats {
  return {
    windowMs,
    deltas: [],
    totalMs: 0,
    refreshMs: 1000 / 60,
    candidateHz: 0,
    candidateRun: 0,
  };
}

/** Clears the window. The detected refresh rate belongs to the display, so it stays. */
export function resetFrameStats(stats: FrameStats): void {
  "worklet";
  stats.deltas.length = 0;
  stats.totalMs = 0;
  stats.candidateHz = 0;
  stats.candidateRun = 0;
}

/** Adds one frame. `deltaMs` is `null` on a frame callback's first frame. */
export function recordFrame(stats: FrameStats, deltaMs: number | null): void {
  "worklet";
  if (deltaMs === null || !(deltaMs > 0)) return;

  let hz = 0;
  for (let i = 0; i < FAST_RATES.length; i++) {
    const interval = 1000 / FAST_RATES[i];
    if (Math.abs(deltaMs - interval) <= interval * RATE_TOLERANCE) {
      hz = FAST_RATES[i];
    }
  }
  stats.candidateRun = hz !== 0 && hz === stats.candidateHz ? stats.candidateRun + 1 : 1;
  stats.candidateHz = hz;
  if (hz !== 0 && stats.candidateRun >= RATE_SAMPLES) {
    stats.refreshMs = Math.min(stats.refreshMs, 1000 / hz);
  }

  stats.deltas.push(deltaMs);
  stats.totalMs += deltaMs;
  // Keep the newest frames that still cover the window.
  while (stats.deltas.length > 1 && stats.totalMs - stats.deltas[0] >= stats.windowMs) {
    stats.totalMs -= stats.deltas[0];
    stats.deltas.shift();
  }
}

export function summarizeFrames(stats: FrameStats): FrameSummary {
  "worklet";
  let worstMs = 0;
  let dropped = 0;
  for (let i = 0; i < stats.deltas.length; i++) {
    const delta = stats.deltas[i];
    if (delta > worstMs) worstMs = delta;
    dropped += Math.max(0, Math.round(delta / stats.refreshMs) - 1);
  }
  const frames = stats.deltas.length;
  return {
    frames,
    avgFps: stats.totalMs > 0 ? (frames * 1000) / stats.totalMs : 0,
    worstMs,
    dropped,
    refreshHz: Math.round(1000 / stats.refreshMs),
  };
}

/** The readout's two lines. `jsFps` is `null` until the JS thread has been sampled. */
export function formatFrameReadout(
  summary: FrameSummary,
  jsFps: number | null,
): { ui: string; js: string } {
  "worklet";
  const js = jsFps === null ? "--" : jsFps.toFixed(0);
  return {
    ui: `UI ${summary.avgFps.toFixed(1)} fps · worst ${summary.worstMs.toFixed(1)} ms · dropped ${summary.dropped}`,
    js: `JS ${js} fps · last 5 s · vs ${summary.refreshHz} Hz`,
  };
}
