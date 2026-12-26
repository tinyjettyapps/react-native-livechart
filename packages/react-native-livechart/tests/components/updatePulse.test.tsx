import { act, render } from "@testing-library/react-native";
import React, { Activity } from "react";
import {
  makeMutable,
  useFrameCallback,
  type SharedValue,
} from "react-native-reanimated";
import { DotOverlay, type LiveReading } from "../../src/components/DotOverlay";
import { MultiSeriesDots } from "../../src/components/MultiSeriesDots";
import type { MultiEngineState } from "../../src/core/useLiveChartEngine";
import { resolvePulse } from "../../src/core/resolveConfig";
import { resolveTheme } from "../../src/theme";
import type { CandlePoint, LiveChartPoint, SeriesConfig } from "../../src/types";
import {
  installMapperRegistry,
  mapperRunsDuring,
  runMapperPass,
} from "../support/mapperRuns";

const { ReducedMotionManager } = jest.requireActual<{
  ReducedMotionManager: { setEnabled: (value: boolean) => void };
}>("react-native-reanimated/lib/module/ReducedMotion");

const mockCircle = jest.fn((_props: unknown) => null);

jest.mock("@shopify/react-native-skia", () => {
  const { View } = jest.requireActual("react-native");
  return { Group: View, BlurMask: View, Circle: (props: unknown) => mockCircle(props) };
});
jest.mock("react-native-reanimated", () => {
  const actual = jest.requireActual("react-native-reanimated");
  return { ...actual, useFrameCallback: jest.fn(actual.useFrameCallback) };
});

const pulse = resolvePulse({ mode: "onUpdate", duration: 900 });

interface Ring {
  r: SharedValue<number>;
  opacity: SharedValue<number>;
}

function ring(): Ring {
  const props = mockCircle.mock.calls
    .map(([p]) => p as Ring & { style?: string })
    .find((p) => p.style === "stroke");
  return props!;
}

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

/** Animation frames asked for over `ms`: none means nothing is animating. */
async function framesDuring(ms: number) {
  const frames = jest.spyOn(globalThis, "requestAnimationFrame");
  await advance(ms);
  const count = frames.mock.calls.length;
  frames.mockRestore();
  return count;
}

async function write(change: () => void) {
  await act(async () => change());
}

beforeAll(installMapperRegistry);
beforeEach(() => {
  jest.useFakeTimers();
  // The UI runtime's animation clock, which only the native side installs. It
  // has to agree with the time the fake `requestAnimationFrame` passes on.
  (globalThis as Record<string, unknown>)._getAnimationTimestamp = () =>
    jest.now();
  mockCircle.mockClear();
  (useFrameCallback as jest.Mock).mockClear();
});
afterEach(() => jest.useRealTimers());

function liveDot(
  reading: LiveReading,
  props: Partial<React.ComponentProps<typeof DotOverlay>> = {},
) {
  return (
    <DotOverlay
      dotX={makeMutable(10)}
      dotY={makeMutable(10)}
      palette={resolveTheme("#3b82f6", "dark")}
      pulse={pulse}
      radius={3}
      ring={null}
      color={undefined}
      reading={reading}
      {...props}
    />
  );
}

async function dot(...args: Parameters<typeof liveDot>) {
  return render(liveDot(...args));
}

describe('pulse.mode: "onUpdate" on the live dot', () => {
  it("is still until the value changes, then plays one pulse", async () => {
    const value = makeMutable(50);
    await dot({ value });
    expect(ring().opacity.value).toBe(0);

    await write(() => value.set(51));
    await advance(450);
    expect(ring().r.value).toBeGreaterThan(9);
    expect(ring().r.value).toBeLessThan(21);
    expect(ring().opacity.value).toBeGreaterThan(0);

    await advance(500);
    expect(ring().opacity.value).toBe(0);
    expect(ring().r.value).toBe(0);
    await advance(5000);
    expect(ring().opacity.value).toBe(0);
  });

  it("does no per-frame work while still", async () => {
    const value = makeMutable(50);
    await dot({ value });
    await write(() => value.set(51));
    expect(await framesDuring(1000)).toBeGreaterThan(0);
    expect(await framesDuring(1000)).toBe(0);
    expect(mapperRunsDuring(() => runMapperPass(10))).toBe(0);
    for (const [, autostart] of (useFrameCallback as jest.Mock).mock.calls) {
      expect(autostart).toBe(false);
    }
  });

  it("does not count the same number written again", async () => {
    const value = makeMutable(50);
    await dot({ value });
    await write(() => value.set(50));
    await advance(100);
    expect(ring().opacity.value).toBe(0);
  });

  it("does not restart for a value that arrives during a pulse", async () => {
    const value = makeMutable(50);
    await dot({ value });
    await write(() => value.set(51));
    await advance(600);
    const before = ring().r.value;
    await write(() => value.set(52));
    await advance(100);
    expect(ring().r.value).toBeGreaterThan(before);
    await advance(300);
    expect(ring().opacity.value).toBe(0);
  });

  it("leaves an interval between pulses on a busy feed", async () => {
    const value = makeMutable(50);
    await dot({ value });
    let starts = 0;
    let playing = false;
    for (let i = 1; i <= 60; i++) {
      await write(() => value.set(50 + i));
      await advance(100);
      const now = ring().opacity.value > 0;
      if (now && !playing) starts++;
      playing = now;
    }
    // 6 s at one pulse every 1.5 s.
    expect(starts).toBe(4);
  });

  it("sees a live candle edited in place", async () => {
    const liveCandle = makeMutable<CandlePoint | null>({
      time: 0,
      open: 1,
      high: 2,
      low: 0,
      close: 1,
    });
    await dot({ value: makeMutable(1), liveCandle });
    expect(ring().opacity.value).toBe(0);
    await write(() =>
      liveCandle.modify((candle) => {
        "worklet";
        candle!.close = 2;
        return candle;
      }),
    );
    await advance(100);
    expect(ring().opacity.value).toBeGreaterThan(0);
  });

  it("sees a point appended in place on a recorded-tip chart", async () => {
    const points = makeMutable<LiveChartPoint[]>([{ time: 0, value: 1 }]);
    await dot({ value: makeMutable(1), points });
    expect(ring().opacity.value).toBe(0);
    await write(() =>
      points.modify((list) => {
        "worklet";
        list.push({ time: 1, value: 2 });
        return list;
      }),
    );
    await advance(100);
    expect(ring().opacity.value).toBeGreaterThan(0);
  });

  it("starts nothing while scrolled back", async () => {
    const value = makeMutable(50);
    const viewEnd = makeMutable<number | null>(1);
    await dot({ value }, { viewEnd });
    await write(() => value.set(51));
    expect(await framesDuring(100)).toBe(0);
    await write(() => viewEnd.set(null));
    await write(() => value.set(52));
    expect(await framesDuring(100)).toBeGreaterThan(0);
  });

  it("starts nothing while the frame loop is off", async () => {
    const value = makeMutable(50);
    const isFrameLoopActive = makeMutable(false);
    await dot({ value }, { isFrameLoopActive });
    await write(() => value.set(51));
    expect(await framesDuring(100)).toBe(0);
    await write(() => isFrameLoopActive.set(true));
    await write(() => value.set(52));
    expect(await framesDuring(100)).toBeGreaterThan(0);
  });

  it("pulses again after its screen was hidden mid-pulse", async () => {
    const value = makeMutable(50);
    const element = liveDot({ value });
    const view = await render(<Activity mode="visible">{element}</Activity>);
    const { opacity } = ring();
    await write(() => value.set(51));
    await advance(100);
    await view.rerender(<Activity mode="hidden">{element}</Activity>);
    await advance(2000);
    await view.rerender(<Activity mode="visible">{element}</Activity>);
    // Not frozen part way through the pulse the hide cancelled.
    expect(opacity.value).toBe(0);
    await write(() => value.set(52));
    await advance(100);
    expect(opacity.value).toBeGreaterThan(0);
  });

  it("stays still under reduce motion", async () => {
    ReducedMotionManager.setEnabled(true);
    const value = makeMutable(50);
    await dot({ value });
    await write(() => value.set(51));
    expect(await framesDuring(100)).toBe(0);
    expect(ring().opacity.value).toBe(0);
    ReducedMotionManager.setEnabled(false);
  });

  it("leaves nothing running when unmounted mid-pulse", async () => {
    const value = makeMutable(50);
    const view = await dot({ value });
    await write(() => value.set(51));
    expect(await framesDuring(100)).toBeGreaterThan(0);
    await view.unmount();
    await advance(20);
    expect(await framesDuring(200)).toBe(0);
  });
});

describe('pulse.mode: "onUpdate" on series dots', () => {
  const series = (id: string, value: number): SeriesConfig => ({
    id,
    value,
    data: [{ time: 0, value }],
    color: "#000",
  });

  async function dots(initial: SeriesConfig[]) {
    const live = makeMutable(initial);
    const engine = {
      timestamp: makeMutable(0),
      displayWindow: makeMutable(60),
      canvasWidth: makeMutable(400),
      canvasHeight: makeMutable(300),
      displayMin: makeMutable(0),
      displayMax: makeMutable(100),
      series: makeMutable(initial),
      displaySeriesValues: makeMutable(initial.map((s) => s.value)),
      seriesOpacities: makeMutable(initial.map(() => 1)),
    } as unknown as MultiEngineState;
    await render(
      <MultiSeriesDots
        engine={engine}
        padding={{ top: 0, left: 0, right: 0, bottom: 0 }}
        colors={["#000", "#111"]}
        radius={3}
        ring={null}
        ringColor="#fff"
        color={undefined}
        pulse={pulse}
        seriesCount={initial.length}
        series={live}
      />,
    );
    const rings = () => {
      const seen = new Map<unknown, Ring>();
      for (const [p] of mockCircle.mock.calls) {
        const props = p as Ring & { style?: string; color: string };
        if (props.style === "stroke") seen.set(props.color, props);
      }
      return [...seen.values()];
    };
    return { live, rings };
  }

  const setValue = (live: SharedValue<SeriesConfig[]>, value: number) =>
    write(() =>
      live.modify((list) => {
        "worklet";
        list[0].value = value;
        return list;
      }),
    );

  it("pulses only the series whose value changed, even edited in place", async () => {
    const t = await dots([series("a", 10), series("b", 20)]);
    await setValue(t.live, 11);
    await advance(100);
    const [a, b] = t.rings();
    expect(a.opacity.value).toBeGreaterThan(0);
    expect(b.opacity.value).toBe(0);
    await advance(1000);
    expect(a.opacity.value).toBe(0);
    expect(await framesDuring(200)).toBe(0);
  });

  it("ignores a reorder and a change to a hidden series", async () => {
    const t = await dots([series("a", 10), series("b", 20)]);
    await write(() => t.live.set([series("b", 20), series("a", 10)]));
    await write(() =>
      t.live.set([{ ...series("b", 25), visible: false }, series("a", 10)]),
    );
    expect(await framesDuring(100)).toBe(0);
    await write(() => t.live.set([series("b", 25), series("a", 11)]));
    expect(await framesDuring(100)).toBeGreaterThan(0);
  });
});
