import { Dimensions } from "react-native";

import {
  isInWindow,
  OFFSCREEN_POLL_MS,
  watchOffscreen,
  type Measurable,
} from "../src/core/offscreenWatcher";

const phone = { width: 400, height: 800 };

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(Dimensions, "get").mockReturnValue({ ...phone, scale: 1, fontScale: 1 });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const poll = () => jest.advanceTimersByTime(OFFSCREEN_POLL_MS);

function chartAt(y: number) {
  const box = { x: 0, y, width: 400, height: 180 };
  const target: Measurable = {
    measureInWindow: (callback) => callback(box.x, box.y, box.width, box.height),
  };
  return { box, target, onChange: jest.fn() };
}

describe("isInWindow", () => {
  it.each([
    ["inside", 0, 100, true],
    ["one point in at the bottom", 0, 799, true],
    ["just below", 0, 800, false],
    ["one point in at the top", 0, -179, true],
    ["just above", 0, -180, false],
    ["on the next page of a pager", 400, 100, false],
    ["on the previous page", -400, 100, false],
  ])("%s", (_, x, y, expected) => {
    expect(isInWindow(x, y, 400, 180, phone)).toBe(expected);
  });

  it("counts an unknown position as on screen", () => {
    expect(isInWindow(0, 5000, 0, 0, phone)).toBe(true);
    expect(isInWindow(0, 5000, 400, 180, { width: 0, height: 0 })).toBe(true);
    expect(isInWindow(NaN, 5000, 400, 180, phone)).toBe(true);
    expect(isInWindow(0, 5000, undefined as never, undefined as never, phone)).toBe(true);
  });
});

describe("watchOffscreen", () => {
  it("runs the three charts in view and stops the other two, wherever the page is", () => {
    const charts = [0, 1, 2, 3, 4].map((i) => chartAt(i * 270));
    const running = charts.map(() => true);
    const stops = charts.map((c, i) => watchOffscreen(() => c.target, (on) => { running[i] = on; }));
    expect(running).toEqual([true, true, true, false, false]);
    charts.forEach((c) => { c.box.y -= 540; });
    poll();
    expect(running).toEqual([false, false, true, true, true]);
    stops.forEach((stop) => stop());
  });

  it("reports only the changes, and the first one right away", () => {
    const chart = chartAt(2000);
    const stop = watchOffscreen(() => chart.target, chart.onChange);
    expect(chart.onChange.mock.calls).toEqual([[false]]);
    poll();
    expect(chart.onChange).toHaveBeenCalledTimes(1);
    chart.box.y = 750;
    poll();
    expect(chart.onChange.mock.calls).toEqual([[false], [true]]);
    stop();
  });

  it("shares one timer and stops it with the last chart", () => {
    const [a, b] = [chartAt(0), chartAt(0)];
    const timers = jest.spyOn(global, "setInterval");
    const stops = [a, b].map((c) => watchOffscreen(() => c.target, c.onChange));
    expect(timers).toHaveBeenCalledTimes(1);
    stops[0]();
    a.box.y = b.box.y = 2000;
    poll();
    expect(a.onChange).not.toHaveBeenCalled();
    expect(b.onChange).toHaveBeenCalledWith(false);
    stops[1]();
    expect(jest.getTimerCount()).toBe(0);
  });

  it("leaves a chart it can't find running, and ignores an answer after it is gone", () => {
    let answer: Parameters<Measurable["measureInWindow"]>[0] = () => {};
    const onChange = jest.fn();
    watchOffscreen(() => null, onChange)();
    const stop = watchOffscreen(() => ({ measureInWindow: (cb) => { answer = cb; } }), onChange);
    poll();
    stop();
    answer(0, 5000, 400, 180);
    expect(onChange).not.toHaveBeenCalled();
  });
});
