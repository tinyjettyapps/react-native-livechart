import { act, render, renderHook } from "@testing-library/react-native";
import React, { Activity, type ReactElement } from "react";
import { makeMutable, type SharedValue } from "react-native-reanimated";
import { LiveChart } from "../src/components/LiveChart";
import { LiveChartSeries } from "../src/components/LiveChartSeries";
import { Atr, Macd, Rsi, Stochastic, Volume } from "../src/components/IndicatorPanel";
import { FibonacciLevels, HorizontalLine, Measure, Rectangle, TrendLine } from "../src/components/Drawing";
import { BollingerBands, Indicator } from "../src/components/Indicator";
import type { ChartEngineScroll, MultiEngineState, SingleEngineState } from "../src/core/useLiveChartEngine";
import type { MultiSeriesEngineConfig } from "../src/core/useLiveChartSeriesEngine";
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
let mockSeriesConfig: MultiSeriesEngineConfig;
jest.mock("../src/core/useLiveChartSeriesEngine", () => {
  const actual = jest.requireActual("../src/core/useLiveChartSeriesEngine");
  return {
    ...actual,
    useLiveChartSeriesEngine: (config: MultiSeriesEngineConfig) => {
      mockSeriesConfig = config;
      return (mockSeriesEngine = actual.useLiveChartSeriesEngine(config));
    },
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

(globalThis as Record<string, unknown>)._getAnimationTimestamp = () => now;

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

const seriesData = makeMutable(lines(1));
const lineData = makeMutable(history(1));
const lineValue = makeMutable(100);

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
    ["a line with drawings", () => {
      const data = history(600);
      const [from, to] = [data[80], data[150]];
      return (
        <LiveChart data={makeMutable(data)} value={makeMutable(data[199].value)} timeWindow={DAY} pulse={false}>
          <TrendLine from={from} to={to} onChange={() => {}} extend="both" />
          <FibonacciLevels from={from} to={to} />
          <HorizontalLine value={from.value} onChange={() => {}} />
          <Rectangle from={from} to={to} onChange={() => {}} />
          <Measure from={from} to={to} onChange={() => {}} />
          <TrendLine onChange={() => {}} />
        </LiveChart>
      );
    }],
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

it("leaves drawings out of the price range, and lets a chart with them sleep", async () => {
  const data = history(1);
  const far = { from: { ...data[150], value: 500 }, to: { ...data[190], value: 900 } };
  await show(
    <LiveChart data={makeMutable(data)} value={makeMutable(100)} timeWindow={60} pulse={false} paused autoSleep>
      <TrendLine {...far} onChange={() => {}} />
      <FibonacciLevels {...far} />
      <HorizontalLine value={700} onChange={() => {}} />
      <Rectangle {...far} />
      <Measure {...far} onChange={() => {}} />
    </LiveChart>,
  );
  await act(async () => { busyFrames(150); });
  expect(busyFrames(60)).toBe(0);
  expect(animationFrames).toHaveLength(0);
  expect(mockEngine.displayMax.get()).toBeLessThan(110);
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

describe("LiveChartSeries without a frame loop", () => {
  const tip = () => mockSeriesEngine.displaySeriesValues.get()[0];
  const setPrice = (series: SharedValue<SeriesConfig[]>, value: number) =>
    act(async () => {
      series.set(series.get().map((item, i) => (i === 0 ? { ...item, value } : item)));
    });

  it("sleeps while paused, with the default pulse, until a price, a prop or a gesture wakes it", async () => {
    const series = makeMutable(lines(1));
    const chart = (timeWindow: number) => <LiveChartSeries series={series} timeWindow={timeWindow} paused autoSleep />;
    const view = await show(chart(60));
    const settled = async () => {
      await act(async () => { busyFrames(150); });
      expect(busyFrames(60)).toBe(0);
      expect(animationFrames).toHaveLength(0);
      expect(active.size).toBe(0);
    };
    await settled();

    const target = tip() + 1;
    await setPrice(series, target);
    // The engine, and the ring of the dot whose price changed.
    expect(animationFrames).toHaveLength(2);
    await settled();
    expect(tip()).toBe(target);

    await view.rerender(chart(30));
    await settled();
    expect(mockSeriesEngine.displayWindow.get()).toBe(30);

    // A pan starts from the live edge of now, not of when the chart fell asleep.
    const { liveEdge, wake } = mockSeriesEngine as unknown as { liveEdge: SharedValue<number>; wake: () => void };
    const stale = liveEdge.get();
    now += 60_000;
    await act(async () => wake());
    expect(liveEdge.get()).toBeGreaterThan(stale + 59);
    expect(animationFrames).toHaveLength(1);
    await settled();
  });

  it("stays awake while it scrolls or a continuous pulse runs", async () => {
    await show(<LiveChartSeries series={makeMutable(lines(1))} timeWindow={60} autoSleep />);
    await act(async () => { busyFrames(150); });
    expect(animationFrames).toHaveLength(1);
    await show(
      <LiveChartSeries series={makeMutable(lines(1))} paused autoSleep dot={{ pulse: { mode: "continuous" } }} />,
    );
    await act(async () => { busyFrames(150); });
    expect(animationFrames).toHaveLength(2);
  });

  it("stops at once and catches up when the gate opens", async () => {
    const series = makeMutable(lines(1));
    const gate = makeMutable<boolean>(true);
    await show(<LiveChartSeries series={series} timeWindow={60} isFrameLoopActive={gate} dot={{ pulse: { mode: "continuous" } }} />);
    await act(async () => { busyFrames(150); });
    await act(async () => { gate.set(false); });
    const before = tip();
    await setPrice(series, before + 1);
    // The write itself, and nothing after it.
    expect(busyFrames(60)).toBeLessThanOrEqual(1);
    expect(tip()).toBe(before);
    await act(async () => { gate.set(true); });
    await act(async () => { busyFrames(150); });
    expect(tip()).toBe(before + 1);
  });

  it("starts no ring for a price behind a closed gate", async () => {
    const series = makeMutable(lines(1));
    const gate = makeMutable<boolean>(true);
    await show(<LiveChartSeries series={series} timeWindow={60} isFrameLoopActive={gate} />);
    await act(async () => { busyFrames(150); });
    await act(async () => { gate.set(false); });
    await setPrice(series, tip() + 1);
    expect(animationFrames).toHaveLength(0);
    await act(async () => { gate.set(true); });
    await setPrice(series, tip() + 2);
    expect(animationFrames).toHaveLength(1);
  });

  it.each<[string, (isStatic: boolean) => ReactElement, () => unknown]>([
    ["LiveChartSeries", (isStatic: boolean) => <LiveChartSeries series={seriesData} timeWindow={60} timeScroll static={isStatic} />, () => mockSeriesEngine],
    ["LiveChart", (isStatic: boolean) => <LiveChart data={lineData} value={lineValue} timeWindow={60} timeScroll static={isStatic} />, () => mockEngine],
  ])("shows live data when a scrolled-back %s becomes static", async (_, chart, latest) => {
    const engine = () => latest() as MultiEngineState & ChartEngineScroll;
    const { rerender } = await show(chart(false));
    await act(async () => { engine().viewEnd.set(seconds - 60); });
    await act(async () => { busyFrames(5); });
    expect(engine().timestamp.get()).toBe(seconds - 60);
    await rerender(chart(true));
    await act(async () => runMapperPass(5));
    expect(engine().timestamp.get()).toBeGreaterThanOrEqual(seconds);
  });

  it("draws a static chart once per change", async () => {
    const series = makeMutable(lines(1));
    const chart = (timeWindow: number, isStatic = true) => (
      <LiveChartSeries series={series} timeWindow={timeWindow} static={isStatic} dot={{ pulse: { mode: "continuous" } }} degen />
    );
    const { container, rerender } = await render(chart(60));
    await act(async () => {
      for (const { props } of container.queryAll(({ props: p }) => p.onLayout !== undefined)) {
        props.onLayout({ nativeEvent: { layout: { width: 400, height: 300 } } });
      }
    });
    await act(async () => runMapperPass(5));
    expect(active.size).toBe(0);
    expect(animationFrames).toHaveLength(0);
    const [first] = series.get();
    expect(tip()).toBe(first.value);
    expect(mockSeriesEngine.displayMin.get()).toBeGreaterThan(90);

    // Lands on the target, with no easing.
    await setPrice(series, 150);
    expect(tip()).toBe(150);
    expect(mockSeriesEngine.displayMax.get()).toBeGreaterThan(150);

    const drawnAt = mockSeriesEngine.timestamp.get();
    now += 5000;
    await rerender(chart(60));
    await act(async () => runMapperPass(5));
    expect(mockSeriesEngine.timestamp.get()).toBe(drawnAt);
    await rerender(chart(20));
    await act(async () => runMapperPass(5));
    expect(mockSeriesEngine.displayWindow.get()).toBe(20);
    expect(mockSeriesEngine.timestamp.get()).toBeGreaterThan(drawnAt + 4);

    await rerender(chart(20, false));
    expect(active.size).toBeGreaterThan(0);
    await act(async () => { busyFrames(5); });
    expect(mockSeriesEngine.timestamp.get()).toBeGreaterThan(drawnAt + 5);
  });
});

describe("LiveChartSeries with indicators", () => {
  const twice = (prices: { value: number }[]) => prices.map(({ value }) => value * 2);
  const withPrice = (series: SharedValue<SeriesConfig[]>, value: number) =>
    act(async () => {
      series.modify((all) => {
        "worklet";
        const { data } = all[1];
        data[data.length - 1].value = value;
        return all;
      });
    });
  const indicators = <><Indicator compute={twice} seriesId="s1" /><BollingerBands /><Volume /><Rsi seriesId="s1" /><Macd /></>;

  it("comes to rest, panels included", async () => {
    await show(<LiveChartSeries series={makeMutable(lines(600))} timeWindow={DAY} dot={STILL}>{indicators}</LiveChartSeries>);
    await act(async () => { busyFrames(150); });
    expect(busyFrames(60)).toBe(0);
  });

  it("wakes to make room for an indicator, and for its next value, then sleeps again", async () => {
    const series = makeMutable(lines(1));
    const chart = (children?: ReactElement) => (
      <LiveChartSeries series={series} timeWindow={60} dot={STILL} paused autoSleep>{children}</LiveChartSeries>
    );
    const view = await show(chart());
    const settled = async () => {
      await act(async () => { busyFrames(200); });
      expect(busyFrames(60)).toBe(0);
      expect(animationFrames).toHaveLength(0);
    };
    await settled();
    expect(mockSeriesEngine.displayMax.get()).toBeLessThan(110);
    await view.rerender(chart(indicators));
    await settled();
    expect(mockSeriesEngine.displayMax.get()).toBeGreaterThan(200);
    // The line itself has room for this price. Twice as much does not fit.
    await withPrice(series, 150);
    await settled();
    expect(mockSeriesEngine.displayMax.get()).toBeGreaterThan(300);
  });

  it("wakes for a new range alone", async () => {
    await show(<LiveChartSeries series={makeMutable(lines(1))} timeWindow={60} dot={STILL} paused autoSleep>{indicators}</LiveChartSeries>);
    await act(async () => { busyFrames(200); });
    expect(animationFrames).toHaveLength(0);
    await act(async () => { mockSeriesConfig.indicatorRanges!.set({ other: [900] }); });
    await act(async () => { busyFrames(200); });
    expect(mockSeriesEngine.displayMax.get()).toBeGreaterThan(900);
    expect(animationFrames).toHaveLength(0);
  });

  it("fits a static chart without easing", async () => {
    const series = makeMutable(lines(1));
    const chart = (children?: ReactElement) => (
      <LiveChartSeries series={series} timeWindow={60} static>{children}</LiveChartSeries>
    );
    const { container, rerender } = await render(chart());
    await act(async () => {
      for (const { props } of container.queryAll(({ props: p }) => p.onLayout !== undefined)) {
        props.onLayout({ nativeEvent: { layout: { width: 400, height: 300 } } });
      }
    });
    expect(mockSeriesEngine.displayMax.get()).toBeLessThan(110);
    await rerender(chart(indicators));
    await act(async () => runMapperPass(5));
    expect(mockSeriesEngine.displayMax.get()).toBeGreaterThan(200);
    await withPrice(series, 150);
    await act(async () => runMapperPass(5));
    expect(mockSeriesEngine.displayMax.get()).toBeGreaterThan(300);
    await rerender(chart());
    await act(async () => runMapperPass(5));
    expect(mockSeriesEngine.displayMax.get()).toBeLessThan(170);
    expect(active.size).toBe(0);
    // Axis labels finish their fades.
    await act(async () => { busyFrames(60); });
    expect(busyFrames(60)).toBe(0);
  });
});

it("pulses by default only when a price arrives", async () => {
  const data = history(600);
  const value = makeMutable(data[199].value);
  await show(<LiveChart data={makeMutable(data)} value={value} timeWindow={DAY} paused autoSleep badge={false} />);
  await act(async () => { busyFrames(150); });
  expect(busyFrames(60)).toBe(0);
  expect(animationFrames).toHaveLength(0);
  // Too small to move the line for long, so what is left is the ring: 0.9 s.
  await act(async () => { value.set(value.get() + 0.001); });
  const busy = busyFrames(120);
  expect(busy).toBeGreaterThan(50);
  expect(busy).toBeLessThan(60);
  expect(animationFrames).toHaveLength(0);
});

it("comes to rest with stochastic and ATR panels, and again after a price", async () => {
  const all = candles(900);
  const liveCandle = makeMutable<CandlePoint | null>(all[199]);
  await show(
    <LiveChart
      data={makeMutable<LiveChartPoint[]>([])}
      value={makeMutable(100)}
      mode="candle"
      candles={makeMutable<CandlePoint[]>(all.slice(0, 199))}
      liveCandle={liveCandle}
      candleWidth={900}
      timeWindow={DAY}
      pulse={false}
    >
      <Stochastic />
      <Atr />
    </LiveChart>,
  );
  await act(async () => { busyFrames(150); });
  expect(busyFrames(60)).toBe(0);
  await act(async () => { liveCandle.set({ ...all[199], close: all[199].close + 0.1 }); });
  expect(busyFrames(3)).toBeGreaterThan(0);
  await act(async () => { busyFrames(150); });
  expect(busyFrames(60)).toBe(0);
});
