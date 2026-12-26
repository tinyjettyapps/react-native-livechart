import { Dimensions } from "react-native";

import {
  isNearWindow,
  OFFSCREEN_MARGIN,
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

describe("isNearWindow", () => {
  it.each([
    ["inside", 0, 100, true],
    ["just below, within the margin", 0, 800 + OFFSCREEN_MARGIN - 1, true],
    ["below", 0, 800 + OFFSCREEN_MARGIN, false],
    ["just above, within the margin", 0, -180 - OFFSCREEN_MARGIN + 1, true],
    ["above", 0, -180 - OFFSCREEN_MARGIN, false],
    ["on the next page of a pager", 400 + OFFSCREEN_MARGIN, 100, false],
    ["on the previous page", -400 - OFFSCREEN_MARGIN, 100, false],
  ])("%s", (_, x, y, expected) => {
    expect(isNearWindow(x, y, 400, 180, phone)).toBe(expected);
  });

  it("counts an unknown position as on screen", () => {
    expect(isNearWindow(0, 5000, 0, 0, phone)).toBe(true);
    expect(isNearWindow(0, 5000, 400, 180, { width: 0, height: 0 })).toBe(true);
    expect(isNearWindow(NaN, 5000, 400, 180, phone)).toBe(true);
    expect(isNearWindow(0, 5000, undefined as never, undefined as never, phone)).toBe(true);
  });
});

describe("watchOffscreen", () => {
  it("reports only the changes, and the first one right away", () => {
    const chart = chartAt(2000);
    const stop = watchOffscreen(() => chart.target, chart.onChange);
    expect(chart.onChange.mock.calls).toEqual([[false]]);
    poll();
    expect(chart.onChange).toHaveBeenCalledTimes(1);
    chart.box.y = 850;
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
