import { renderHook } from "@testing-library/react-native";

import { DEFAULT_PADDING } from "../../src/draw/line";
import type { EngineState } from "../../src/core/useLiveChartEngine";
import { formatTime as defaultFormatTime } from "../../src/lib/format";
import { useXAxis } from "../../src/hooks/useXAxis";
import type { ClosedHours } from "../../src/math/closedHours";
import { withSharedValueAccessors } from "../support/sharedValueMock";

type LabelCache = Record<number, { alpha: number; text: string }>;

// Jest runs a derived value once, so hand the test the axis mapper to run as
// often as a display link would, and count writes to its label cache.
const mockCache = { value: {} as LabelCache, writes: 0 };
jest.mock("react-native-reanimated", () => {
  const React = jest.requireActual("react") as typeof import("react");
  const actual = jest.requireActual("react-native-reanimated");
  return {
    ...actual,
    useSharedValue: (initial: LabelCache | number) => {
      const ref = React.useRef<unknown>(null);
      if (ref.current === null) {
        if (typeof initial === "number") {
          let value = initial;
          ref.current = { get: () => value, set: (next: number) => { value = next; } };
        } else {
          mockCache.value = initial;
          ref.current = {
            get: () => mockCache.value,
            set: (next: LabelCache) => {
              mockCache.writes++;
              mockCache.value = next;
            },
          };
        }
      }
      return ref.current;
    },
    useDerivedValue: (updater: () => unknown) => ({ get: updater }),
  };
});

const mockTimeTicks = jest.fn();
jest.mock("../../src/math/intervals", () => {
  const actual = jest.requireActual("../../src/math/intervals");
  return {
    ...actual,
    timeTicks: (...args: unknown[]) => {
      mockTimeTicks();
      return actual.timeTicks(...args);
    },
  };
});

const font = {
  getSize: () => 12,
  measureText: (s: string) => ({ x: 0, y: 0, width: s.length * 8, height: 12 }),
} as never;

function makeEngine(windowSecs: number): EngineState {
  return withSharedValueAccessors({
    data: { value: [] },
    value: { value: 1 },
    displayValue: { value: 1 },
    displayMin: { value: 0 },
    displayMax: { value: 10 },
    displayWindow: { value: windowSecs },
    timeWindow: { value: windowSecs },
    canvasWidth: { value: 400 },
    canvasHeight: { value: 200 },
    timestamp: { value: 1700000000 },
  }) as unknown as EngineState;
}

async function mountAxis(engine: EngineState) {
  const { result } = await renderHook(() =>
    useXAxis(engine, DEFAULT_PADDING, (t) => `t${Math.round(t)}`, font),
  );
  const frames = (count: number) => {
    for (let i = 0; i < count; i++) result.current.xAxisEntries.get();
  };
  return frames;
}

beforeEach(() => {
  mockCache.value = {};
  mockCache.writes = 0;
});

describe("useXAxis label cache", () => {
  it("replaces the tick set in one mapper run when minGap changes with a frozen engine", async () => {
    const engine = makeEngine(120);
    const formatTime = () => "·";
    const { result, rerender } = await renderHook(
      ({ gap }: { gap: number }) => useXAxis(engine, DEFAULT_PADDING, formatTime, font, gap),
      { initialProps: { gap: 30 } },
    );
    for (let frame = 0; frame < 80; frame++) result.current.xAxisEntries.get();
    const dense = result.current.xAxisEntries.get();
    expect(dense.length).toBeGreaterThan(2);

    // A paused engine provides no more frames: the new mapper runs only once.
    await rerender({ gap: 120 });
    const wide = result.current.xAxisEntries.get();
    expect(wide.length).toBeGreaterThan(1);
    expect(wide.length).toBeLessThan(dense.length);
    for (let i = 1; i < wide.length; i++) {
      expect(wide[i].x - wide[i - 1].x).toBeGreaterThanOrEqual(120);
    }

    // Newly added labels also reach their final alpha without another frame.
    await rerender({ gap: 30 });
    expect(result.current.xAxisEntries.get()).toEqual(dense);
    const settledWrites = mockCache.writes;
    for (let frame = 0; frame < 50; frame++) result.current.xAxisEntries.get();
    expect(mockCache.writes).toBe(settledWrites);
  });

  // The target key set spans one interval past each edge, so its outermost keys
  // sit outside the plot at alpha 0. They used to be deleted and re-created on
  // alternate runs, so every run rewrote the cache the mapper reads, and an idle
  // chart repainted every frame.
  it("stops writing its label cache once settled, while nothing moves", async () => {
    const frames = await mountAxis(makeEngine(60));
    frames(100); // fade-ins settle
    const settledWrites = mockCache.writes;
    frames(50);
    expect(mockCache.writes).toBe(settledWrites);
    // What stays cached includes the off-plot target keys, at alpha 0 (never drawn).
    expect(Object.values(mockCache.value).some((label) => label.alpha === 0)).toBe(true);
  });

  // As after a pinch in on a live chart: a label is on its way in from the right edge,
  // so what it fades to keeps moving. Its fade used to trail that until it was 50 px in.
  it("finishes a fade while the chart moves on", async () => {
    const engine = makeEngine(40);
    engine.timestamp.value += 3;
    const frames = await mountAxis(engine);
    const halfPixel = (0.5 * 40) / (400 - DEFAULT_PADDING.left - DEFAULT_PADDING.right);
    let runsWithoutStep = 0;
    for (let frame = 0; frame < 160; frame++) {
      const hasStepped = frame % 3 === 0;
      if (hasStepped) engine.timestamp.value += halfPixel;
      // A frame runs the axis when the clock stepped, or when the last run wrote its own cache.
      const isAwake = mockCache.writes > 0;
      mockCache.writes = 0;
      if (hasStepped || isAwake) frames(1);
      if (frame > 60 && !hasStepped && mockCache.writes > 0) runsWithoutStep++;
    }
    const alphas = Object.values(mockCache.value).map((label) => label.alpha);
    expect(alphas.some((alpha) => alpha > 0.3 && alpha < 1)).toBe(true);
    expect(runsWithoutStep).toBe(0);
  });

  it("shows no labels for a time that is no date, and has them back after it", async () => {
    const engine = makeEngine(6 * 3600);
    engine.timestamp.value = NaN;
    const frames = await mountAxis(engine);
    frames(3);
    engine.timestamp.value = 1700000000;
    frames(100);
    const good = Object.keys(mockCache.value).map(Number).filter((key) => !Number.isNaN(key));
    expect(good.length).toBeGreaterThan(2);
    expect(Object.keys(mockCache.value)).toHaveLength(good.length);
  });

  it("still deletes labels that leave the target set", async () => {
    const engine = makeEngine(60);
    const frames = await mountAxis(engine);
    frames(100);
    const wideKeys = Object.keys(mockCache.value).map(Number);

    engine.displayWindow.value = 5; // zoom in
    engine.timeWindow.value = 5;
    frames(100);

    const now = engine.timestamp.value;
    const kept = Object.keys(mockCache.value).map(Number);
    const farOutside = wideKeys.filter((key) => key / 100 < now - 30);
    expect(kept.length).toBeGreaterThan(0);
    expect(farOutside.length).toBeGreaterThan(0);
    for (const key of farOutside) expect(kept).not.toContain(key);
  });
});

describe("useXAxis in windows wider than two hours", () => {
  const HOUR = 3600;
  const at = (day: number, hour: number) => new Date(2026, 2, day, hour).getTime() / 1000;
  async function mount(windowSecs: number, formatTime: (t: number) => string) {
    const engine = makeEngine(windowSecs);
    engine.timestamp.set(at(13, 15));
    const { result } = await renderHook(() => useXAxis(engine, DEFAULT_PADDING, formatTime, font));
    const settle = () => {
      for (let frame = 0; frame < 150; frame++) result.current.xAxisEntries.get();
      return result.current.xAxisEntries.get().map(({ label }) => label);
    };
    return { engine, settle, read: () => result.current.xAxisEntries.get() };
  }

  it("says the date where a day starts, in the chart's own text only", async () => {
    const { settle } = await mount(30 * HOUR, defaultFormatTime);
    expect(settle()).toEqual(["12:00", "18:00", "13 Mar", "06:00", "12:00"]);

    const formatTime = jest.fn((t: number) => String((t - at(13, 0)) / HOUR));
    const custom = await mount(30 * HOUR, formatTime);
    expect(custom.settle()).toEqual(["-12", "-6", "0", "6", "12"]);
    for (const call of formatTime.mock.calls) expect(call).toHaveLength(1);
  });

  it("changes the text of a label that stays while the window gets wider", async () => {
    const { engine, settle } = await mount(2 * HOUR, defaultFormatTime);
    engine.timestamp.set(at(13, 1));
    expect(settle()).toContain("00:00:00");
    engine.timeWindow.set(3 * HOUR);
    engine.displayWindow.set(3 * HOUR);
    expect(settle()).toEqual(["22:30", "23:00", "23:30", "13 Mar", "00:30"]);
    engine.timeWindow.set(2 * HOUR);
    engine.displayWindow.set(2 * HOUR);
    expect(settle()).toContain("00:00:00");
  });

  it("keeps a date over the clock time it overlaps", async () => {
    const wide = { ...(font as object), measureText: (s: string) => ({ width: s.length * 14 }) } as never;
    const engine = makeEngine(30 * HOUR);
    engine.timestamp.set(at(13, 15));
    const { result } = await renderHook(() => useXAxis(engine, DEFAULT_PADDING, defaultFormatTime, wide));
    for (let frame = 0; frame < 150; frame++) result.current.xAxisEntries.get();
    const seen = result.current.xAxisEntries.get().map(({ label }) => label);
    expect(seen).toContain("13 Mar");
    expect(seen.length).toBeLessThan(5);
  });

  it.each([60, 30 * HOUR, 365 * 24 * HOUR])(
    "works out its ticks once for all frames until the window of %d s reaches the next",
    async (windowSecs) => {
      const { engine, settle, read } = await mount(windowSecs, defaultFormatTime);
      settle();
      mockTimeTicks.mockClear();
      for (let frame = 0; frame < 600; frame++) {
        engine.timestamp.set(engine.timestamp.get() + 1 / 60);
        read();
      }
      // Ten seconds: a window of one minute has a label every ten.
      expect(mockTimeTicks.mock.calls.length).toBeLessThanOrEqual(1);
    },
  );

  it("finds new ticks when the closed hours change", async () => {
    const engine = makeEngine(6 * HOUR);
    engine.timestamp.set(at(13, 15));
    const night = { from: [at(13, 11)], to: [at(13, 11) + 90 * 60], seam: [at(13, 11)] };
    const { result, rerender } = await renderHook(
      ({ closed }: { closed: ClosedHours | null }) =>
        useXAxis(engine, DEFAULT_PADDING, defaultFormatTime, font, 60, closed),
      { initialProps: { closed: null as ClosedHours | null } },
    );
    const settle = () => {
      for (let frame = 0; frame < 150; frame++) result.current.xAxisEntries.get();
      return result.current.xAxisEntries.get().map(({ label }) => label);
    };
    expect(settle()).toContain("12:00");
    await rerender({ closed: night });
    expect(settle()).toEqual(["10:00", "13:00", "14:00", "15:00", "16:00"]);
  });
});
