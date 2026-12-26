import { act, render } from "@testing-library/react-native";
import React, { type ReactElement } from "react";
import { makeMutable, type SharedValue } from "react-native-reanimated";

import { LiveChart } from "../src/components/LiveChart";
import { LiveChartSeries } from "../src/components/LiveChartSeries";
import type { ChartEngineScroll, MultiEngineState, SingleEngineState } from "../src/core/useLiveChartEngine";
import type { MultiSeriesEngineConfig } from "../src/core/useLiveChartSeriesEngine";
import type { useCrosshair } from "../src/hooks/useCrosshair";
import type { useCrosshairSeries } from "../src/hooks/useCrosshairSeries";
import type { LiveChartProps, LiveChartSeriesProps, ScrubPointMulti, SeriesConfig } from "../src/types";
import { installMapperRegistry, mapperCount, mapperRunsDuring, runMapperPass } from "./support/mapperRuns";

jest.mock("react-native-worklets", () => ({
  ...jest.requireActual("react-native-worklets"),
  scheduleOnUI: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
  scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
}));

/** What each chart made, by the shared value its prices are in. */
interface Made {
  engine: (SingleEngineState | MultiEngineState) & ChartEngineScroll & { drawnViewEnd: SharedValue<number | null> };
  crosshair: ReturnType<typeof useCrosshair> & ReturnType<typeof useCrosshairSeries>;
  pan: Handlers;
  pinch: Handlers;
  panOptions: { scrubActive: SharedValue<boolean> };
}
type Handlers = { handlers: Record<"onStart" | "onUpdate" | "onChange" | "onFinalize", (event?: object) => void> };
const mockMade = new Map<unknown, Partial<Made>>();
let mockLatest: Partial<Made>;
const mockStart = (source: unknown, engine: unknown) => {
  mockLatest = mockMade.get(source) ?? {};
  mockLatest.engine = engine as Made["engine"];
  mockMade.set(source, mockLatest);
  return engine;
};
jest.mock("../src/core/useLiveChartEngine", () => {
  const actual = jest.requireActual("../src/core/useLiveChartEngine");
  return { ...actual, useLiveChartEngine: (config: { dataChangeSource: unknown }) => mockStart(config.dataChangeSource, actual.useLiveChartEngine(config)) };
});
jest.mock("../src/core/useLiveChartSeriesEngine", () => {
  const actual = jest.requireActual("../src/core/useLiveChartSeriesEngine");
  return {
    ...actual,
    useLiveChartSeriesEngine: (config: MultiSeriesEngineConfig) => mockStart(config.seriesChangeSource, actual.useLiveChartSeriesEngine(config)),
  };
});
jest.mock("../src/hooks/useCrosshair", () => {
  const actual = jest.requireActual("../src/hooks/useCrosshair");
  return { ...actual, useCrosshair: (...args: unknown[]) => (mockLatest.crosshair = actual.useCrosshair(...args)) };
});
jest.mock("../src/hooks/useCrosshairSeries", () => {
  const actual = jest.requireActual("../src/hooks/useCrosshairSeries");
  return { ...actual, useCrosshairSeries: (...args: unknown[]) => (mockLatest.crosshair = actual.useCrosshairSeries(...args)) };
});
jest.mock("../src/hooks/usePanScroll", () => {
  const actual = jest.requireActual("../src/hooks/usePanScroll");
  return {
    ...actual,
    usePanScroll: (options: Made["panOptions"]) => {
      mockLatest.panOptions = options;
      return (mockLatest.pan = actual.usePanScroll(options));
    },
  };
});
jest.mock("../src/hooks/usePinchZoom", () => {
  const actual = jest.requireActual("../src/hooks/usePinchZoom");
  return { ...actual, usePinchZoom: (options: object) => (mockLatest.pinch = actual.usePinchZoom(options)) };
});

// Real frames and mappers, against a clock the test moves.
const callbacks = new Map<number, (frame: object) => void>();
const active = new Set<number>();
installMapperRegistry();
(globalThis as Record<string, unknown>)._frameCallbackRegistry = {
  registerFrameCallback: (callback: () => void, id: number) => callbacks.set(id, callback),
  unregisterFrameCallback: (id: number) => {
    callbacks.delete(id);
    active.delete(id);
  },
  manageStateFrameCallback: (id: number, on: boolean) => {
    if (on) active.add(id);
    else active.delete(id);
  },
};
const FRAME_MS = 1000 / 60;
const START = 1_700_000_000_000;
const NOW = START / 1000;
let now = START;
beforeEach(() => {
  now = START;
  mockMade.clear();
  jest.spyOn(Date, "now").mockImplementation(() => now);
});
afterEach(() => jest.restoreAllMocks());

const frames = (count: number) =>
  act(async () => {
    for (let i = 0; i < count; i++) {
      now += FRAME_MS;
      for (const id of active) callbacks.get(id)!({ timestamp: now, timeSincePreviousFrame: FRAME_MS });
      runMapperPass(1);
    }
  });

/** A price each second for ten minutes. */
const history = (start: number) =>
  Array.from({ length: 601 }, (_, i) => ({ time: NOW - 600 + i, value: start + i / 10 }));
const coins = (...starts: number[]): SeriesConfig[] =>
  starts.map((start, i) => ({ id: `c${i}`, data: history(start), value: start + 60 }));

const link = () => ({
  viewport: {
    end: makeMutable<number | null>(null),
    window: makeMutable<number | null>(null),
    windowSmoothing: false,
  },
  yRangeScale: makeMutable(1),
  sharedTime: makeMutable<number | null>(null),
});
type Link = ReturnType<typeof link>;
const linked = ({ sharedTime, ...rest }: Link) => ({
  ...rest,
  scrub: { sharedTime },
  timeWindow: 60,
  timeScroll: true,
  zoom: true,
  returnToLive: false,
  insets: { right: 60 },
});

/** A line and two charts of several coins, linked. */
async function setup(
  shared: Link = link(),
  props: { line?: Partial<LiveChartProps>; a?: Partial<LiveChartSeriesProps>; b?: Partial<LiveChartSeriesProps> } = {},
) {
  const lineData = makeMutable(history(100));
  const a = makeMutable(coins(10, 20));
  const b = makeMutable(coins(1000, 1500));
  const value = makeMutable(160);
  const tree = (more: typeof props = {}): ReactElement => (
    <>
      <LiveChart data={lineData} value={value} {...linked(shared)} {...props.line} {...more.line} />
      <LiveChartSeries series={a} {...linked(shared)} {...props.a} {...more.a} />
      <LiveChartSeries series={b} {...linked(shared)} {...props.b} {...more.b} />
    </>
  );
  const view = await render(tree());
  await act(async () => {
    for (const { props: { onLayout } } of view.container.queryAll((item) => item.props.onLayout !== undefined)) {
      onLayout({ nativeEvent: { layout: { width: 400, height: 300 } } });
    }
  });
  await frames(3);
  const charts = [lineData, a, b].map((source) => mockMade.get(source) as Made);
  return {
    shared,
    charts,
    series: [a, b],
    rerender: (more: typeof props) => view.rerender(tree(more)),
    unmount: () => view.unmount(),
    /** The times each chart shows, relative to when the test began. */
    times: () => charts.map(({ engine }) => [engine.timestamp.get() - engine.displayWindow.get() - NOW, engine.timestamp.get() - NOW].map((t) => Number(t.toFixed(3)))),
  };
}
/** Live, each chart's clock moves in steps of half a pixel, which is 0.09 s here. */
const same = (all: number[][], expected = all[0]) => {
  for (const [start, end] of all) {
    expect(Math.abs(start - expected[0])).toBeLessThan(0.1);
    expect(Math.abs(end - expected[1])).toBeLessThan(0.1);
  }
};

describe("a linked LiveChartSeries", () => {
  it("shows the times of the others, in the past, past live, and live again", async () => {
    const { shared, times } = await setup();
    same(times());
    await act(async () => {
      shared.viewport.end.set(NOW - 200);
      shared.viewport.window.set(100);
    });
    await frames(1);
    same(times(), [-300, -200]);
    // Where the forming candle of another chart ends.
    await act(async () => shared.viewport.end.set(NOW + 20));
    await frames(1);
    same(times(), [-80, 20]);
    await act(async () => {
      shared.viewport.end.set(null);
      shared.viewport.window.set(null);
    });
    await frames(300);
    const [start, end] = times()[0];
    expect(end - start).toBeCloseTo(60, 2);
    expect(end).toBeGreaterThan(4);
    same(times());
  });

  it.each([0, 1, 2])("follows a drag and a pinch on chart %i, with prices arriving", async (leader) => {
    const { charts, series, times } = await setup();
    const { pan, pinch } = charts[leader];
    const trade = () =>
      series[0].modify((all) => {
        "worklet";
        all[0].value += 1;
        return all;
      });
    await act(async () => {
      pan.handlers.onStart();
      pan.handlers.onChange({ changeX: 100, changeY: 0, translationY: 0 });
      trade();
    });
    await frames(1);
    same(times());
    expect(times()[0][1]).toBeLessThan(-10);
    const parked = times()[0];
    await act(async () => {
      pinch.handlers.onStart();
      pinch.handlers.onChange({ scale: 2, focalX: 200, numberOfPointers: 2 });
      trade();
    });
    await frames(1);
    same(times());
    expect(times()[0][1] - times()[0][0]).toBeCloseTo((parked[1] - parked[0]) / 2);
  });

  it.each([
    [0, false], [1, false], [2, false], [1, undefined],
  ])("stays live while chart %i is pinched (windowSmoothing %s)", async (leader, windowSmoothing) => {
    const shared = link();
    const { charts, times } = await setup(shared, { a: { viewport: { ...shared.viewport, windowSmoothing } } });
    const { pinch } = charts[leader];
    await act(async () => pinch.handlers.onStart());
    for (const scale of [0.5, 1.5, 3]) {
      const [, before] = times()[0];
      await act(async () => pinch.handlers.onChange({ scale, focalX: 60, numberOfPointers: 2 }));
      await frames(12);
      const [start, end] = times()[leader];
      expect(shared.viewport.end.get()).toBeNull();
      expect(end - before).toBeCloseTo((12 * FRAME_MS) / 1000, 0);
      expect(end - start).toBeCloseTo(60 / scale, 2);
    }
    await frames(200);
    same(times());
  });

  it("makes no room for a time horizon, which the others wouldn't show", async () => {
    const timeHorizon = { at: NOW + 30, progress: makeMutable(1) };
    const { times, unmount } = await setup(link(), { a: { timeHorizon } });
    same(times());
    await unmount();
    const alone = await setup(link(), { a: { timeHorizon, viewport: false } });
    expect(alone.times()[1][1]).toBeCloseTo(30);
    expect(alone.times()[0][1]).toBeLessThan(1);
  });

  it("eases a window the app sets unless told otherwise, but never a pinch of its own", async () => {
    const shared = link();
    const smooth = { viewport: { ...shared.viewport, windowSmoothing: undefined } };
    const { charts, times } = await setup(shared, { a: smooth });
    await act(async () => shared.viewport.window.set(120));
    await frames(1);
    const width = (i: number) => times()[i][1] - times()[i][0];
    expect(width(2)).toBe(120);
    expect(width(1)).toBeGreaterThan(60);
    expect(width(1)).toBeLessThan(80);
    await frames(300);
    expect(width(1)).toBeCloseTo(120, 2);
    await act(async () => {
      charts[1].pinch.handlers.onStart();
      charts[1].pinch.handlers.onChange({ scale: 2, focalX: 200, numberOfPointers: 2 });
    });
    await frames(1);
    expect(width(1)).toBeCloseTo(60, 2);
    same(times());
  });

  it("leaves the shared values alone when its own scrolling is turned off", async () => {
    const { shared, rerender } = await setup();
    await act(async () => shared.viewport.end.set(NOW - 200));
    await frames(2);
    await rerender({ a: { timeScroll: false }, b: { timeScroll: { overscroll: 0.2 } } });
    await frames(5);
    expect(shared.viewport.end.get()).toBe(NOW - 200);
  });

  it("holds still while it may not draw, and is right when it returns", async () => {
    const gate = makeMutable<boolean>(true);
    const { shared, charts, times } = await setup(link(), { b: { isFrameLoopActive: gate } });
    await act(async () => gate.set(false));
    await frames(2);
    const before = times()[2];
    const { engine, crosshair } = charts[2];
    let published = 0;
    const watched = Object.values(engine).concat([crosshair.scrubX, crosshair.scrubActive, crosshair.tooltipLayout]) as (SharedValue<unknown> | undefined)[];
    const sharedValues: unknown[] = [shared.viewport.end, shared.viewport.window, engine.timeWindow];
    watched.forEach((item, i) => {
      if (typeof item?.addListener === "function" && !sharedValues.includes(item)) item.addListener(-9000 - i, () => { published++; });
    });
    // A time that is on its picture, then one that isn't.
    await act(async () => shared.sharedTime.set(NOW - 30));
    await frames(1);
    expect(charts[1].crosshair.scrubActive.get()).toBe(true);
    expect(published).toBe(0);
    await act(async () => {
      shared.viewport.end.set(NOW - 200);
      shared.viewport.window.set(100);
      shared.yRangeScale.set(2);
      shared.sharedTime.set(NOW - 250);
    });
    await frames(5);
    expect(times().slice(0, 2)).toEqual([[-300, -200], [-300, -200]]);
    expect(times()[2]).toEqual(before);
    expect(published).toBe(0);
    await act(async () => gate.set(true));
    await frames(1);
    same(times());
    expect(crosshair.scrubTime.get()).toBeCloseTo(NOW - 250, 3);
  });

  it("calculates next to nothing while it is stopped and others scroll", async () => {
    const shared = link();
    const gate = makeMutable<boolean>(true);
    const view = await render(<LiveChartSeries series={makeMutable(coins(10, 20))} {...linked(shared)} isFrameLoopActive={gate} />);
    await act(async () => {
      for (const { props: { onLayout } } of view.container.queryAll((item) => item.props.onLayout !== undefined)) {
        onLayout({ nativeEvent: { layout: { width: 400, height: 300 } } });
      }
    });
    await frames(3);
    await act(async () => gate.set(false));
    await frames(2);
    let ran = 0;
    await act(async () => {
      ran = mapperRunsDuring(() => shared.viewport.end.set(NOW - 200));
    });
    expect(ran).toBeLessThan(5);
  });
});

describe("scrub.sharedTime on LiveChartSeries", () => {
  const touch = (chart: Made, seconds: number, name: "onStart" | "onUpdate" = "onStart") => {
    const { canvasWidth, timestamp, displayWindow } = chart.engine;
    const right = canvasWidth.get() - 60;
    // The left inset is the same on all: read it off the crosshair's own time.
    const left = 12;
    const x = right - ((timestamp.get() - (NOW + seconds)) / displayWindow.get()) * (right - left);
    const { handlers } = chart.crosshair.gesture;
    return act(async () => {
      if (name === "onStart") {
        handlers.onTouchesDown!({ changedTouches: [{ x, y: 80 }] } as never, {} as never);
        now += 1000;
      }
      handlers[name as "onStart"]!({ x, y: 80 } as never);
      // A reaction that writes asks for another pass, which a device adds itself.
      runMapperPass(2);
    });
  };
  const lift = (chart: Made) => act(async () => chart.crosshair.gesture.handlers.onFinalize!({} as never, true));
  const shown = (charts: Made[]) =>
    charts.map(({ crosshair }) => (crosshair.scrubActive.get() ? Math.round((crosshair.scrubTime.get() - NOW) * 10) / 10 : null));
  /** What a chart's `onScrub` was told: values, or null. */
  const told = (onScrub: jest.Mock) =>
    onScrub.mock.calls.map(([point]: [ScrubPointMulti | null]) => point && point.seriesValues.map(({ value }) => Math.round(value)));

  it.each([0, 1, 2])("shows chart %i's time on all, each with its own prices", async (leader) => {
    const onScrub = jest.fn();
    const starts = [jest.fn(), jest.fn(), jest.fn()];
    const { shared, charts } = await setup(link(), {
      line: { onGestureStart: starts[0] },
      a: { onGestureStart: starts[1] },
      b: { onScrub, onGestureStart: starts[2] },
    });
    expect(shared.sharedTime.get()).toBeNull();
    onScrub.mockClear();
    await touch(charts[leader], -30);
    const [at] = shown(charts);
    expect(at).not.toBeNull();
    expect(shown(charts)).toEqual([at, at, at]);
    await touch(charts[leader], -20, "onUpdate");
    const [next] = shown(charts);
    expect(next! - at!).toBeCloseTo(10, 0);
    expect(shown(charts)).toEqual([next, next, next]);
    // 60 s ago to now is 54 to 60 above the start.
    const last = told(onScrub).at(-1)!;
    expect(last[0]).toBeCloseTo(1058, -1);
    expect(last[1] - last[0]).toBe(500);
    // Nothing locks scrolling where there is no finger.
    expect(charts.map(({ panOptions }) => panOptions.scrubActive.get())).toEqual([0, 1, 2].map((i) => i === leader));
    expect(starts.map((start) => start.mock.calls.length)).toEqual([0, 1, 2].map((i) => Number(i === leader)));

    await lift(charts[leader]);
    expect(shown(charts)).toEqual([null, null, null]);
    expect(shared.sharedTime.get()).toBeNull();
    expect(told(onScrub).filter((values) => values === null)).toHaveLength(1);
    expect(told(onScrub).at(-1)).toBeNull();
  });

  it("shares the time from the gesture itself, not once the chart has worked it out", async () => {
    const { shared, charts, unmount } = await setup();
    // Nothing is worked out any more.
    await unmount();
    await touch(charts[1], -30);
    expect(shared.sharedTime.get()).toBeCloseTo(NOW - 30, 0);
    await touch(charts[1], -20, "onUpdate");
    expect(shared.sharedTime.get()).toBeCloseTo(NOW - 20, 0);
  });

  it("shows the tooltip of a follower, and hides it off screen", async () => {
    const onScrub = jest.fn();
    const { shared, charts } = await setup(undefined, { a: { onScrub } });
    onScrub.mockClear();
    await act(async () => shared.sharedTime.set(NOW - 30));
    const { crosshair } = charts[1];
    expect(crosshair.scrubTime.get()).toBeCloseTo(NOW - 30, 3);
    expect(crosshair.scrubDotY.get()).toBeGreaterThan(0);
    await act(async () => shared.viewport.end.set(NOW - 100));
    await frames(1);
    expect(shown(charts)).toEqual([null, null, null]);
    expect(told(onScrub).at(-1)).toBeNull();
    await act(async () => shared.viewport.end.set(NOW - 20));
    await frames(1);
    expect(shown(charts)).toEqual([-30, -30, -30]);
  });

  it("ends the reading once when no coin has a price there", async () => {
    const onScrub = jest.fn();
    const { shared, series } = await setup(undefined, { a: { onScrub } });
    await act(async () => shared.sharedTime.set(NOW - 30));
    onScrub.mockClear();
    await act(async () => series[0].set(series[0].get().map((coin) => ({ ...coin, visible: false }))));
    await frames(1);
    await act(async () => shared.sharedTime.set(null));
    expect(told(onScrub)).toEqual([null]);
  });

  it("works on a chart alone as before, for the same work", async () => {
    const count = async (scrub: LiveChartSeriesProps["scrub"]) => {
      const made = await setup(undefined, { a: { scrub }, b: { scrub } });
      const mappers = mapperCount();
      const { timestamp } = made.charts[1].engine;
      const ran = mapperRunsDuring(() => timestamp.set(timestamp.get() + 1));
      expect(made.charts[1].crosshair.scrubActive === made.charts[1].crosshair.scrubGestureActive).toBe(scrub === true);
      await made.unmount();
      return { mappers, ran };
    };
    const alone = await count(true);
    const shared = await count({ sharedTime: makeMutable<number | null>(null) });
    // One reaction per linked chart.
    expect(shared.mappers).toBe(alone.mappers + 2);
    expect(shared.ran).toBeLessThanOrEqual(alone.ran + 2);
  });
});
