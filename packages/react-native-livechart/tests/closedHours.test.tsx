import { act, render, renderHook } from "@testing-library/react-native";
import React from "react";
import { makeMutable, type SharedValue } from "react-native-reanimated";

import { LiveChart } from "../src/components/LiveChart";
import type { EngineConfig, useLiveChartEngine } from "../src/core/useLiveChartEngine";
import { useClosedHours } from "../src/hooks/useClosedHours";
import type { useCrosshair } from "../src/hooks/useCrosshair";
import type {
  CandlePoint,
  ChartOverlayContext,
  LiveChartPoint,
  LiveChartProps,
  Marker,
  ScrubPoint,
  TooltipRenderProps,
} from "../src/types";
import {
  installMapperRegistry,
  mapperCount,
  runMapperPass,
} from "./support/mapperRuns";

// Whole charts on Reanimated's real mapper registry, with real engine frames.
let mockEngine: ReturnType<typeof useLiveChartEngine>;
let mockCrosshair: ReturnType<typeof useCrosshair>;
let mockEntries: SharedValue<{ x: number; label: string }[]>;
let mockInputs: EngineConfig;
// The engine's frame loop first, then the ones the drawing hooks start.
let mockLoops: { current: (dt: number) => boolean }[] = [];
function mockCapture(path: string, name: string, keep: (result: never, input: never) => void) {
  const actual = jest.requireActual(path);
  return {
    ...actual,
    [name]: (...args: unknown[]) => {
      const result = actual[name](...args);
      keep(result as never, args[0] as never);
      return result;
    },
  };
}
jest.mock("../src/core/useLiveChartEngine", () =>
  mockCapture("../src/core/useLiveChartEngine", "useLiveChartEngine", (engine, inputs) => {
    mockEngine = engine;
    mockInputs = inputs;
  }),
);
jest.mock("../src/hooks/useCrosshair", () =>
  mockCapture("../src/hooks/useCrosshair", "useCrosshair", (crosshair) => {
    mockCrosshair = crosshair;
  }),
);
jest.mock("../src/hooks/useXAxis", () =>
  mockCapture("../src/hooks/useXAxis", "useXAxis", (axis: { xAxisEntries: never }) => {
    mockEntries = axis.xAxisEntries;
  }),
);
jest.mock("../src/hooks/useDemandFrameLoop", () => ({
  useDemandFrameLoop: (
    _enabled: boolean,
    _prepare: () => unknown[],
    tick: (dt: number) => boolean,
  ) => {
    const loop = jest.requireActual<typeof import("react")>("react").useRef(tick);
    loop.current = tick;
    if (!mockLoops.includes(loop)) mockLoops.push(loop);
    return () => {};
  },
}));
installMapperRegistry();

// One night: closed from 1000 to 2000.
const NIGHT = [{ from: 1000, to: 2000 }];
const point = (time: number, value = time): LiveChartPoint => ({ time, value });
const history = () =>
  [960, 970, 980, 990, 1000, 1500, 2000, 2010, 2020, 2030].map((t) => point(t));
const candle = (time: number): CandlePoint => ({ time, open: 1, high: 3, low: 0, close: 2 });
const times = (items: { time: number }[]) => items.map((item) => item.time);

async function mount(props: Partial<LiveChartProps> = {}) {
  mockLoops = [];
  const data = makeMutable(history());
  const value = makeMutable(2030);
  const chart = (extra: Partial<LiveChartProps>) => (
    <LiveChart
      data={data} value={value} timeWindow={60} nowOverride={2030}
      closedHours={NIGHT} autoSleep pulse={false} {...extra}
    />
  );
  const view = await render(chart(props));
  // Enough frames to settle. Whether the engine still wants more.
  const frame = () => {
    let awake = false;
    for (let i = 0; i < 40; i++) {
      awake = mockLoops[0].current(16.67);
      mockLoops.slice(1).forEach((loop) => loop.current(16.67));
    }
    return awake;
  };
  await act(async () => {
    mockEngine.canvasWidth.set(400);
    mockEngine.canvasHeight.set(300);
    frame();
    runMapperPass(100);
  });
  return {
    data,
    frame,
    update: async (next: Partial<LiveChartProps>) => {
      await view.rerender(chart(next));
      await act(async () => {
        frame();
        runMapperPass(100);
      });
    },
  };
}

/** Put a finger where a chart time is drawn. */
async function scrubTo(chartTime: number) {
  const { timestamp, displayWindow, canvasWidth } = mockEngine;
  const x = plotX(canvasWidth.get(), timestamp.get(), displayWindow.get(), chartTime);
  const { handlers } = mockCrosshair.gesture as unknown as {
    handlers: { onStart: (event: { x: number; y: number }) => void };
  };
  await act(async () => {
    handlers.onStart({ x, y: 80 });
    runMapperPass(3);
  });
}
const INSETS = { left: 0, right: 0, top: 0, bottom: 0 };
const plotX = (width: number, now: number, window: number, time: number) =>
  ((time - (now - window)) / window) * width;

afterEach(() => {
  jest.useRealTimers();
});

describe("a chart without closed hours", () => {
  it("gets its own props back and registers nothing", async () => {
    const props = { data: makeMutable(history()), value: makeMutable(1), onScrub: jest.fn() };
    const before = mapperCount();
    const { result } = await renderHook(() => useClosedHours(props));
    expect(mapperCount()).toBe(before);
    const { closedHours, formatRealTime, ...rest } = result.current;
    expect(closedHours).toBeNull();
    expect(typeof formatRealTime).toBe("function");
    expect(rest).toEqual(props);
    expect(rest.data).toBe(props.data);
    expect(rest.onScrub).toBe(props.onScrub);
  });
});

describe("times in", () => {
  it("puts sessions side by side", async () => {
    await mount();
    expect(times(mockEngine.data.get())).toEqual([960, 970, 980, 990, 1000, 1000, 1010, 1020, 1030]);
    expect(mockEngine.timestamp.get()).toBe(1030);
    expect(mockEngine.displayWindow.get()).toBeCloseTo(60);
  });

  it("follows edits made in place with modify()", async () => {
    const { data } = await mount();
    const redraw = jest.fn();
    mockEngine.data.addListener(-99, redraw);
    data.modify((points) => {
      "worklet";
      points.push({ time: 2040, value: 7 });
      return points;
    });
    expect(mockEngine.data.get().at(-1)).toEqual(point(1040, 7));
    data.modify((points) => {
      "worklet";
      points[0].value = -5;
      return points;
    });
    expect(mockEngine.data.get()[0]).toEqual(point(960, -5));
    // The converted array is edited in place too, so it has to be published.
    expect(redraw).toHaveBeenCalledTimes(2);
  });

  it("converts candles and the forming one", async () => {
    const candles = makeMutable([candle(980), candle(990), candle(1000), candle(2000)]);
    const liveCandle = makeMutable<CandlePoint | null>(candle(2010));
    await mount({ mode: "candle", candles, liveCandle, candleWidth: 10 });
    expect(times(mockInputs.candles!.get()!)).toEqual([980, 990, 1000]);
    expect(mockInputs.liveCandle!.get()).toEqual(candle(1010));
    liveCandle.set(candle(1500));
    expect(mockInputs.liveCandle!.get()).toBeNull();
  });

  it("converts everything else that carries a time", async () => {
    const threshold = { series: makeMutable([point(990), point(2010)]) };
    const range = { end: makeMutable<number | null>(2010), window: makeMutable<number | null>(null) };
    const { result } = await renderHook(() =>
      useClosedHours({
        data: makeMutable(history()),
        value: makeMutable(1),
        closedHours: NIGHT,
        viewport: range,
        threshold,
        lineGaps: [{ from: 990, to: 2010, kind: "no-trades" }, { from: 1000, to: 2000, kind: "unavailable" }],
        candleGaps: { gaps: [{ from: 2010, to: 2020, kind: "unknown" }], bridge: false } as never,
        segments: [{ from: 1100, to: 1900 }, { from: 2010, label: "today" }],
        referenceLines: [
          { value: 5, label: "price" },
          { from: 990, to: 2010 },
          { from: 1100, to: 1200, id: "night" },
          { series: [point(970), point(2020)] } as never,
        ],
      }),
    );
    const chart = result.current;
    expect(times((chart.threshold!.series as SharedValue<LiveChartPoint[]>).get())).toEqual([990, 1010]);
    expect((chart.viewport as typeof range).end.get()).toBe(1010);
    expect((chart.viewport as typeof range).window).toBe(range.window);
    expect(chart.lineGaps).toEqual([{ from: 990, to: 1010, kind: "no-trades" }]);
    expect(chart.candleGaps).toMatchObject({ gaps: [{ from: 1010, to: 1020 }] });
    expect(chart.segments).toEqual([{ from: 1010, to: undefined, label: "today" }]);
    expect(chart.referenceLines).toEqual([
      { value: 5, label: "price" },
      { from: 990, to: 1010 },
      // Still there, so the indexes the app gets back match, but it draws nothing.
      { id: "night" },
      { series: [point(970), point(1020, 2020)] },
    ]);
  });

  it("labels real times on the axis, at their open-time positions", async () => {
    await mount({
      insets: INSETS, timeWindow: 60, xAxis: { minGap: 20 },
      formatTime: (t) => { "worklet"; return String(t); },
    });
    const entries = mockEntries.get();
    expect(entries.length).toBeGreaterThan(2);
    for (const { x, label } of entries) {
      const real = Number(label);
      expect(real < 1000 || real >= 2000).toBe(true);
      const chartTime = real < 1000 ? real : real - 1000;
      expect(x).toBeCloseTo(plotX(400, 1030, mockEngine.displayWindow.get(), chartTime), 3);
    }
  });
});

describe("times out", () => {
  const markers = () => makeMutable<Marker[]>([{ id: "overnight", kind: "trade", time: 1400, data: 1 }]);

  it("reports real times from a scrub", async () => {
    const onScrub = jest.fn();
    await mount({ insets: INSETS, onScrub, markers: markers(), scrub: { markers: true } });
    await scrubTo(1020);
    const last = () => onScrub.mock.lastCall![0] as ScrubPoint;
    expect(last().time).toBeCloseTo(2020, 0);
    await scrubTo(990);
    expect(last().time).toBeCloseTo(990, 0);
    await scrubTo(1000);
    expect(last().markers).toEqual([{ id: "overnight", kind: "trade", time: 1400, data: 1 }]);
  });

  it("reports the scrubbed candle at its real time", async () => {
    const onScrub = jest.fn();
    const onScrubCandleChange = jest.fn();
    await mount({
      insets: INSETS, mode: "candle", candleWidth: 10, onScrub, onScrubCandleChange,
      candles: makeMutable([candle(980), candle(990), candle(2000), candle(2010)]),
      liveCandle: makeMutable<CandlePoint | null>(candle(2020)),
    });
    await scrubTo(1005);
    expect(onScrub.mock.lastCall![0].candle).toEqual(candle(2000));
    expect(onScrubCandleChange).toHaveBeenLastCalledWith(candle(2000));
  });

  it("formats and hands out real times in the tooltip, overlay and markers", async () => {
    let tooltip!: TooltipRenderProps;
    let overlay!: ChartOverlayContext;
    const seen: Marker[] = [];
    const gap = { from: 2012, to: 2018, kind: "no-trades" as const };
    await mount({
      insets: INSETS,
      markers: markers(),
      lineGaps: [gap],
      scrub: { markers: true },
      formatTime: (t) => { "worklet"; return `at ${Math.round(t)}`; },
      renderTooltip: (ctx) => { tooltip = ctx; return null; },
      renderOverlay: (ctx) => { overlay = ctx; return null; },
      renderMarker: (marker) => { seen.push(marker); return null; },
    });
    await scrubTo(1020);
    expect(tooltip.time.get()).toBeCloseTo(2020, 0);
    expect(tooltip.timeStr.get()).toBe("at 2020");
    await scrubTo(1015);
    expect(tooltip.gap.get()).toEqual(gap);
    await scrubTo(1000);
    expect(times(tooltip.markers.get())).toEqual([1400]);
    expect(seen[0]).toEqual({ id: "overnight", kind: "trade", time: 1400, data: 1 });

    const scale = overlay.scale.get();
    expect(scale.now).toBe(2030);
    const x = overlay.timeToX(990, scale);
    expect(overlay.timeToX(2010, scale) - x).toBeCloseTo((20 / 60) * 400, 0);
    expect(overlay.xToTime(x, scale)).toBeCloseTo(990, 6);
    expect(overlay.xToTime(overlay.timeToX(2010, scale), scale)).toBeCloseTo(2010, 6);
  });

  it("wraps the callbacks no gesture reaches here", async () => {
    const calls = { onMarkerPress: jest.fn(), onScrubAction: jest.fn(), onVisibleRangeChange: jest.fn() };
    const { result } = await renderHook(() =>
      useClosedHours({ data: makeMutable(history()), value: makeMutable(1), closedHours: NIGHT, ...calls }),
    );
    const chart = result.current;
    const pressed = { id: "a", kind: "trade", time: 1000, realTime: 1400 } as Marker;
    const event = { point: { x: 1, y: 2 }, index: 0, isGrouped: true };
    chart.onMarkerPress!({ ...event, marker: pressed, members: [pressed] });
    const marker = { id: "a", kind: "trade", time: 1400 };
    expect(calls.onMarkerPress).toHaveBeenLastCalledWith({ ...event, marker, members: [marker] });
    chart.onMarkerPress!(null);
    expect(calls.onMarkerPress).toHaveBeenLastCalledWith(null);
    chart.onScrubAction!({ price: 1, time: 1010, x: 0, y: 0, candle: candle(1010) });
    expect(calls.onScrubAction).toHaveBeenCalledWith({ price: 1, time: 2010, x: 0, y: 0, candle: candle(2010) });
    chart.onVisibleRangeChange!({ startSec: 970, endSec: 1030, following: true });
    expect(calls.onVisibleRangeChange).toHaveBeenCalledWith({ startSec: 970, endSec: 2030, following: true });
  });
});

describe("the clock", () => {
  const at = (seconds: number) => jest.setSystemTime(seconds * 1000);
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ["queueMicrotask", "nextTick", "setImmediate"] });
    at(995);
  });

  it("stands still while trading is closed, then goes on at the open", async () => {
    const { frame } = await mount({ nowOverride: undefined });
    expect(mockEngine.timestamp.get()).toBeCloseTo(995);
    expect(frame()).toBe(true);
    at(1001);
    frame();
    // Within a fraction of a pixel, like any clock tick.
    expect(mockEngine.timestamp.get()).toBeCloseTo(1000, 0);
    // Nothing moves any more, so the frame loop may stop.
    expect(frame()).toBe(false);
    at(1999);
    expect(frame()).toBe(false);
    expect(mockEngine.timestamp.get()).toBeCloseTo(1000, 0);
    at(2003);
    expect(frame()).toBe(true);
    expect(mockEngine.timestamp.get()).toBeCloseTo(1003, 0);
  });

  it("wakes a sleeping chart at the open", async () => {
    at(1990);
    await mount({ nowOverride: undefined });
    // Waking refreshes the live edge ahead of the next frame.
    const { liveEdge } = mockEngine;
    liveEdge.set(-1);
    jest.advanceTimersByTime(9_000);
    expect(liveEdge.get()).toBe(-1);
    jest.advanceTimersByTime(1_100);
    expect(liveEdge.get()).toBeCloseTo(1000, 0);
  });

  it("holds `nowOverride` at the close too", async () => {
    await mount({ nowOverride: 1700 });
    expect(mockEngine.timestamp.get()).toBe(1000);
  });
});

describe("prop changes", () => {
  const WEEKEND = [{ from: 500, to: 900 }, ...NIGHT];

  it("keeps the same real time in view while scrolled back", async () => {
    const { update } = await mount({ timeScroll: true });
    mockEngine.viewEnd.set(1010);
    await update({ timeScroll: true, closedHours: WEEKEND });
    expect(mockEngine.viewEnd.get()).toBe(610);
    expect(mockEngine.timestamp.get()).toBe(610);
    await update({ timeScroll: true, closedHours: undefined });
    expect(mockEngine.viewEnd.get()).toBe(2010);
    await update({ timeScroll: true });
    expect(mockEngine.viewEnd.get()).toBe(1010);
  });

  it("keeps a paused chart where it is", async () => {
    const { update } = await mount();
    await update({ paused: true });
    await update({ paused: true, closedHours: WEEKEND });
    expect(mockEngine.timestamp.get()).toBe(630);
  });

  it("takes an inline array with the same spans for no change", async () => {
    const { update } = await mount();
    const { data } = mockEngine;
    const before = data.get();
    const changed = jest.fn();
    data.addListener(-99, changed);
    await update({ closedHours: [{ from: 1200, to: 2000 }, { from: 1000, to: 1300 }] });
    expect(mockEngine.data.get()).toBe(before);
    expect(changed).not.toHaveBeenCalled();
    data.removeListener(-99);
  });

  it("switches off and on again without losing the data", async () => {
    const { update, data } = await mount({ closedHours: undefined });
    expect(times(mockEngine.data.get())).toEqual(times(data.get()));
    await update({});
    expect(times(mockEngine.data.get()).slice(-2)).toEqual([1020, 1030]);
    expect(mockEngine.timestamp.get()).toBe(1030);
    await update({ closedHours: undefined });
    expect(times(mockEngine.data.get())).toEqual(times(data.get()));
    expect(mockEngine.timestamp.get()).toBe(2030);
  });

  it("switches to another history", async () => {
    const { update } = await mount();
    await update({ data: makeMutable([point(2005), point(2025)]) });
    expect(times(mockEngine.data.get())).toEqual([1005, 1025]);
  });
});

describe("an app-owned viewport", () => {
  it("stays in real time, whoever moves it", async () => {
    const end = makeMutable<number | null>(2010);
    const viewport = { end, window: makeMutable<number | null>(null) };
    const { frame, update } = await mount({ viewport });
    expect(mockEngine.timestamp.get()).toBe(1010);
    end.set(990);
    frame();
    expect(mockEngine.timestamp.get()).toBe(990);
    mockEngine.viewEnd.set(1005);
    expect(end.get()).toBe(2005);
    // A closed time shows the close, and is not overwritten.
    end.set(1500);
    expect(mockEngine.viewEnd.get()).toBe(1000);
    expect(end.get()).toBe(1500);
    end.set(2010);
    await update({ viewport, closedHours: [{ from: 500, to: 900 }, ...NIGHT] });
    expect(mockEngine.timestamp.get()).toBe(610);
    expect(end.get()).toBe(2010);
    mockEngine.viewEnd.set(null);
    expect(end.get()).toBeNull();
  });
});
