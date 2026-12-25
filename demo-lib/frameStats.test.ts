import {
  createFrameStats,
  formatFrameReadout,
  recordFrame,
  resetFrameStats,
  summarizeFrames,
  type FrameStats,
} from "./frameStats";

function feed(stats: FrameStats, deltaMs: number, times: number) {
  for (let i = 0; i < times; i++) recordFrame(stats, deltaMs);
}

it("reads a steady 60 Hz display as 60 fps with nothing dropped", () => {
  const stats = createFrameStats();
  feed(stats, 1000 / 60, 120);
  const summary = summarizeFrames(stats);
  expect(summary).toMatchObject({ frames: 120, dropped: 0, refreshHz: 60 });
  expect(summary.avgFps).toBeCloseTo(60);
  expect(summary.worstMs).toBeCloseTo(16.67, 1);
});

it("measures drops against 120 Hz once the display has shown that rate", () => {
  const stats = createFrameStats();
  feed(stats, 1000 / 120, 120);
  expect(summarizeFrames(stats)).toMatchObject({ dropped: 0, refreshHz: 120 });
  // A 16.7 ms frame is on time at 60 Hz but misses one refresh at 120 Hz.
  feed(stats, 1000 / 60, 10);
  expect(summarizeFrames(stats)).toMatchObject({ dropped: 10, refreshHz: 120 });
});

it("detects 90 Hz", () => {
  const stats = createFrameStats();
  feed(stats, 1000 / 90, 5);
  expect(summarizeFrames(stats).refreshHz).toBe(90);
});

it("ignores isolated short frames on a 60 Hz display", () => {
  const stats = createFrameStats();
  for (let i = 0; i < 20; i++) {
    feed(stats, 1000 / 120, 4);
    recordFrame(stats, 1000 / 60);
  }
  expect(summarizeFrames(stats).refreshHz).toBe(60);
});

it("reports a stall as the worst frame and the refreshes it missed", () => {
  const stats = createFrameStats();
  feed(stats, 1000 / 60, 60);
  recordFrame(stats, 500);
  const summary = summarizeFrames(stats);
  expect(summary.worstMs).toBe(500);
  expect(summary.dropped).toBe(29);
  expect(summary.avgFps).toBeCloseTo(61 / 1.5);
});

it("rolls old frames out of the window", () => {
  const stats = createFrameStats(1000);
  recordFrame(stats, 200);
  feed(stats, 20, 50);
  expect(summarizeFrames(stats)).toMatchObject({ frames: 50, worstMs: 20, dropped: 0 });
  // A frame longer than the whole window is still reported.
  recordFrame(stats, 3000);
  expect(summarizeFrames(stats)).toMatchObject({ frames: 1, worstMs: 3000 });
});

it("skips a first frame with a null delta, and non-positive deltas", () => {
  const stats = createFrameStats();
  recordFrame(stats, null);
  recordFrame(stats, 0);
  expect(summarizeFrames(stats)).toEqual({
    frames: 0,
    avgFps: 0,
    worstMs: 0,
    dropped: 0,
    refreshHz: 60,
  });
});

it("reset clears the window and keeps the detected refresh rate", () => {
  const stats = createFrameStats();
  feed(stats, 1000 / 120, 10);
  recordFrame(stats, 100);
  resetFrameStats(stats);
  expect(summarizeFrames(stats)).toMatchObject({
    frames: 0,
    avgFps: 0,
    worstMs: 0,
    dropped: 0,
    refreshHz: 120,
  });
});

it("formats the two readout lines", () => {
  const stats = createFrameStats();
  feed(stats, 20, 5);
  const summary = summarizeFrames(stats);
  expect(formatFrameReadout(summary, 59.6)).toEqual({
    ui: "UI 50.0 fps · worst 20.0 ms · dropped 0",
    js: "JS 60 fps · last 5 s · vs 60 Hz",
  });
  expect(formatFrameReadout(summary, null).js).toContain("JS -- fps");
});
