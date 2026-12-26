import { act, render, renderHook } from "@testing-library/react-native";
import React, { Activity, type ReactElement } from "react";
import { makeMutable } from "react-native-reanimated";
import { LiveChart } from "../src/components/LiveChart";
import { LiveChartSeries } from "../src/components/LiveChartSeries";
import { Macd, Rsi, Volume } from "../src/components/IndicatorPanel";
import { BollingerBands, Indicator } from "../src/components/Indicator";
import type { MultiEngineState, SingleEngineState } from "../src/core/useLiveChartEngine";
import type { CandlePoint, LiveChartPoint, Momentum, SeriesConfig } from "../src/types";
import { DEFAULT_PADDING } from "../src/draw/line";
import { useBadge } from "../src/hooks/useBadge";
import { useXAxis } from "../src/hooks/useXAxis";
import { useYAxis } from "../src/hooks/useYAxis";
import { hexToRgb, lerpColor } from "../src/math/color";
import { resolveTheme } from "../src/theme";
import { installMapperRegistry, mapperRunsDuring, runMapperPass } from "./support/mapperRuns";

jest.mock("react-native-worklets", () => ({
  ...jest.requireActual("react-native-worklets"),
  scheduleOnUI: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
}));

let mockEngine: SingleEngineState;
jest.mock("../src/core/useLiveChartEngine", () => {
  const actual = jest.requireActual("../src/core/useLiveChartEngine");
  return {
    ...actual,
    useLiveChartEngine: (...args: unknown[]) => (mockEngine = actual.useLiveChartEngine(...args)),
  };
});

let mockSeriesEngine: MultiEngineState;
jest.mock("../src/core/useLiveChartSeriesEngine", () => {
  const actual = jest.requireActual("../src/core/useLiveChartSeriesEngine");
  return {
    ...actual,
    useLiveChartSeriesEngine: (...args: unknown[]) =>
      (mockSeriesEngine = actual.useLiveChartSeriesEngine(...args)),
  };
});

// A phone gets warm from the frames a chart draws while nothing happens. Here the
// real frame callbacks and mappers run against a clock the test moves.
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
let now = START;
beforeEach(() => {
  now = START;
  jest.spyOn(Date, "now").mockImplementation(() => now);
  animationFrames = [];
  jest.spyOn(globalThis, "requestAnimationFrame").mockImplementation((step) => animationFrames.push(step));
});
afterEach(() => jest.restoreAllMocks());

let animationFrames: ((time: number) => void)[] = [];

/** How many of the next frames made at least one mapper run. */
function busyFrames(frames: number): number {
  let busy = 0;
  for (let i = 0; i < frames; i++) {
    now += FRAME_MS;
    const ran = mapperRunsDuring(() => {
      const due = animationFrames;
      animationFrames = [];
      for (const step of due) step(now);
      for (const id of active) callbacks.get(id)!({ timestamp: now, timeSincePreviousFrame: FRAME_MS });
      runMapperPass(1);
    });
    if (ran > 0) busy++;
  }
  return busy;
}

async function show(chart: ReactElement) {
  const view = await render(chart);
  const { container } = view;
  const sized = container.queryAll(({ props }) => props.onLayout !== undefined);
  await act(async () => {
    for (const { props } of sized) props.onLayout({ nativeEvent: { layout: { width: 400, height: 300 } } });
  });
  // Settling in: a still chart that never woke up would prove nothing.
  await act(async () => { expect(busyFrames(3)).toBeGreaterThan(0); });
  return view;
}

const seconds = START / 1000;
const history = (step: number, offset = 0) =>
  Array.from({ length: 200 }, (_, i) => ({ time: seconds - (199 - i) * step, value: 100 + offset + Math.sin(i / 5) }));
const candles = (step: number) =>
  history(step).map(({ time, value }) => ({
    time: Math.floor(time / step) * step, open: value - 0.2, high: value + 0.5, low: value - 0.5, close: value, volume: 5,
  }));
const lines = (step: number): SeriesConfig[] =>
  [0, 1].map((k) => {
    const data = history(step, k);
    return { id: `s${k}`, data, value: data[199].value, color: "#3b82f6" };
  });

const DAY = 86_400;
const STILL = { pulse: false };

describe("without new prices", () => {
  it.each([
    ["lines", () => <LiveChartSeries series={makeMutable(lines(600))} timeWindow={DAY} dot={STILL} />],
    ["a candle series", () => (
      <LiveChartSeries
        series={makeMutable<SeriesConfig[]>([{ id: "c", data: [], value: 100, candles: candles(900), candleWidth: 900 }])}
        timeWindow={DAY}
        dot={STILL}
      />
    )],
    ["a line", () => {
      const data = history(600);
      return <LiveChart data={makeMutable(data)} value={makeMutable(data[199].value)} timeWindow={DAY} pulse={false} />;
    }],
    ["candles with indicators and panels", () => (
      <LiveChart
        data={makeMutable<LiveChartPoint[]>([])}
        value={makeMutable(100)}
        mode="candle"
        candles={makeMutable<CandlePoint[]>(candles(900))}
        liveCandle={makeMutable<CandlePoint | null>(null)}
        candleWidth={900}
        timeWindow={DAY}
        pulse={false}
      >
        <BollingerBands />
        <Volume />
        <Rsi />
        <Macd />
      </LiveChart>
    )],
  ])("rests while %s would move less than half a pixel", async (_, chart) => {
    await show(chart());
    await act(async () => { busyFrames(150); });
    expect(busyFrames(60)).toBe(0);
  });

  it("puts a paused chart with indicators to sleep, and a price wakes it", async () => {
    const data = makeMutable(history(1));
    const value = makeMutable(100);
    await show(
      <LiveChart data={data} value={value} timeWindow={60} pulse={false} paused autoSleep>
        <BollingerBands />
        <Volume />
        <Rsi />
        <Macd />
      </LiveChart>,
    );
    await act(async () => { busyFrames(150); });
    expect(busyFrames(60)).toBe(0);
    expect(animationFrames).toHaveLength(0);
    await act(async () => { value.set(103); });
    expect(animationFrames).toHaveLength(1);
    await act(async () => { busyFrames(20); });
    expect(mockEngine.displayValue.get()).toBeGreaterThan(101);
    await act(async () => { busyFrames(150); });
    expect(mockEngine.displayValue.get()).toBe(103);
    expect(busyFrames(60)).toBe(0);
    expect(animationFrames).toHaveLength(0);
  });

  it("steps a minute of lines by half a pixel at a time", async () => {
    await show(<LiveChartSeries series={makeMutable(lines(1))} timeWindow={60} dot={STILL} />);
    await act(async () => { busyFrames(150); });
    // 400 px for 60 s: about 13 half-pixel steps a second.
    const busy = busyFrames(60);
    expect(busy).toBeGreaterThan(8);
    expect(busy).toBeLessThan(30);
  });

  it("parks the clock of a pulse between two rings", async () => {
    await show(
      <LiveChartSeries series={makeMutable(lines(600))} timeWindow={DAY} dot={{ pulse: { interval: 2000, duration: 500 } }} />,
    );
    await act(async () => { busyFrames(150); });
    // One ring of half a second in two.
    expect(busyFrames(120)).toBeLessThan(40);
  });
});

it("draws a series again when its history is edited in place", async () => {
  const series = makeMutable(lines(600));
  await show(<LiveChartSeries series={series} timeWindow={DAY} dot={STILL} />);
  await act(async () => { busyFrames(150); });
  await act(async () => {
    series.modify((all) => {
      "worklet";
      all[0].data[150].value += 0.1;
      return all;
    });
  });
  expect(busyFrames(3)).toBeGreaterThan(0);
  await act(async () => { busyFrames(150); });
  expect(busyFrames(60)).toBe(0);
});

it("keeps an indicator in the price range after its screen was hidden", async () => {
  const data = makeMutable(history(600));
  const value = makeMutable(100);
  const far = (prices: { value: number }[]) => prices.map(() => 200);
  const screen = (mode: "visible" | "hidden") => (
    <LiveChart data={data} value={value} timeWindow={DAY} pulse={false}>
      <Activity mode={mode}><Indicator compute={far} /></Activity>
    </LiveChart>
  );
  const view = await show(screen("visible"));
  await act(async () => { busyFrames(150); });
  expect(mockEngine.displayMax.get()).toBeGreaterThan(200);
  await view.rerender(screen("hidden"));
  await act(async () => { busyFrames(150); });
  expect(mockEngine.displayMax.get()).toBeLessThan(110);
  await view.rerender(screen("visible"));
  await act(async () => { busyFrames(150); });
  expect(mockEngine.displayMax.get()).toBeGreaterThan(200);
});

const font = {
  getSize: () => 12,
  measureText: (text: string) => ({ x: 0, y: 0, width: text.length * 7, height: 12 }),
  getGlyphIDs: (text: string) => Array.from(text, () => 1),
  getGlyphWidths: (ids: number[]) => ids.map(() => 7),
  getMetrics: () => ({ ascent: -9.6, descent: 2.4, leading: 0 }),
} as never;
const stillEngine = () => ({
  displayValue: makeMutable(50), displayMin: makeMutable(0), displayMax: makeMutable(100),
  displayWindow: makeMutable(60), timeWindow: makeMutable(60), canvasWidth: makeMutable(400),
  canvasHeight: makeMutable(300), timestamp: makeMutable(1000),
});

it("publishes the axis labels once for each small step", async () => {
  const engine = stillEngine();
  const { result } = await renderHook(() => ({
    x: useXAxis(engine as never, DEFAULT_PADDING, String, font).xAxisEntries,
    y: useYAxis(engine as never, DEFAULT_PADDING, String, font).yAxisEntries,
  }));
  await act(async () => runMapperPass(100));
  let x = 0;
  let y = 0;
  result.current.x.addListener(-1, () => { x++; });
  result.current.y.addListener(-1, () => { y++; });
  for (let step = 0; step < 200; step++) {
    await act(async () => {
      engine.timestamp.set(engine.timestamp.get() + 0.075);
      runMapperPass(3);
    });
  }
  // Labels fade at the edges, and each new alpha is an input of the same worklet.
  expect(x).toBe(200);
  for (let step = 0; step < 200; step++) {
    await act(async () => {
      engine.displayMin.set(engine.displayMin.get() + 0.1);
      engine.displayMax.set(engine.displayMax.get() + 0.1);
      runMapperPass(3);
    });
  }
  // One for each of the two bounds.
  expect(y).toBeLessThanOrEqual(400);
});

it("stops redrawing the badge once its color has turned", async () => {
  const palette = resolveTheme("#3b82f6", "dark");
  const engine = stillEngine() as never;
  const up = hexToRgb(palette.dotUp);
  const momentum = makeMutable<Momentum>("flat");
  const { result } = await renderHook(() =>
    useBadge(engine, DEFAULT_PADDING, palette, (v) => v.toFixed(2), font, "default", true, momentum),
  );
  await act(async () => runMapperPass(5));
  const colors: string[] = [];
  result.current.addListener(-1, ({ bgColor }) => { colors.push(bgColor); });
  // Each step asks for the next one, a frame later.
  await act(async () => {
    momentum.set("up");
    runMapperPass(120);
  });
  const steps = colors.length;
  expect(steps).toBeGreaterThan(20);
  await act(async () => runMapperPass(60));
  expect(colors).toHaveLength(steps);
  expect(colors[colors.length - 1]).toBe(lerpColor(up, up, 1));
});

it("comes to rest after a line was hidden", async () => {
  const series = makeMutable(lines(600));
  await show(<LiveChartSeries series={series} timeWindow={DAY} dot={STILL} />);
  await act(async () => { busyFrames(150); });
  const [first, second] = series.get();
  await act(async () => { series.set([first, { ...second, visible: false }]); });
  expect(busyFrames(5)).toBe(5);
  await act(async () => { busyFrames(150); });
  expect(mockSeriesEngine.seriesOpacities.get()).toEqual([1, 0]);
  expect(busyFrames(60)).toBe(0);
});
