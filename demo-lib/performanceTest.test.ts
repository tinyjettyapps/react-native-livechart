import {
  createPerformanceTest,
  formatMinute,
  formatProgress,
  recordTestFrame,
  TEST_MINUTES,
  verdict,
  type PerformanceTest,
} from "./performanceTest";

/** Runs `seconds` of frames `deltaMs` apart. Returns whether the test ended. */
function run(test: PerformanceTest, seconds: number, deltaMs = 1000 / 60) {
  let isOver = false;
  for (let i = 0; i < Math.round((seconds * 1000) / deltaMs); i++) isOver = recordTestFrame(test, deltaMs);
  return isOver;
}

it("leaves the warm-up out, then ends after the last minute", () => {
  const test = createPerformanceTest();
  recordTestFrame(test, 900); // the frame that mounted five charts
  expect(formatProgress(test)).toBe("Warming up…");
  run(test, 2.2);
  expect(run(test, 30)).toBe(false);
  expect(formatProgress(test)).toMatch(/^0:(29|30) of 5:00 · 60\.0 fps this minute$/);
  expect(run(test, 60 * TEST_MINUTES - 31)).toBe(false);
  expect(run(test, 2)).toBe(true);
  expect(test.minutes).toHaveLength(TEST_MINUTES);
  for (const minute of test.minutes) {
    expect(formatMinute(minute)).toBe("60.0 fps · 0.0% missed · worst 17 ms");
  }
  expect(verdict(test)).toBe("The last minute was as fast as the first.");
  // Frames that still arrive add nothing.
  expect(recordTestFrame(test, 500)).toBe(true);
  expect(test.minutes[TEST_MINUTES - 1].worstMs).toBeLessThan(17);
});

it("keeps every minute apart, so a phone that slows down is noticed", () => {
  const test = createPerformanceTest();
  run(test, 3.1);
  run(test, 60 * (TEST_MINUTES - 1));
  run(test, 60, 1000 / 30);
  expect(formatMinute(test.minutes[0])).toContain("60.0 fps · 0.0% missed");
  expect(formatMinute(test.minutes[TEST_MINUTES - 1])).toMatch(/^30\.\d fps · (49|50)\.\d% missed · worst 33 ms$/);
  expect(verdict(test)).toMatch(/^The last minute was (49|50)% slower than the first/);
});

it("counts missed frames against a 120 Hz screen", () => {
  const test = createPerformanceTest();
  run(test, 3, 1000 / 120);
  run(test, 20, 1000 / 60);
  expect(formatMinute(test.minutes[0])).toMatch(/(49|50)\.\d% missed/);
});

it("draws no conclusion from a run that was stopped", () => {
  const test = createPerformanceTest();
  run(test, 90);
  expect(verdict(test)).toContain("Stopped early");
});
