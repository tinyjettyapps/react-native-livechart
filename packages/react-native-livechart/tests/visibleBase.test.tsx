import { act, render } from "@testing-library/react-native";
import React, { type ReactElement, type ReactNode } from "react";
import { makeMutable, type SharedValue } from "react-native-reanimated";
import { FibonacciLevels } from "../src/components/Drawing";
import { Indicator, MovingAverage } from "../src/components/Indicator";
import { Rsi } from "../src/components/IndicatorPanel";
import { LiveChartSeries } from "../src/components/LiveChartSeries";
import type { ChartPadding } from "../src/draw/line";
import type { ChartEngineScroll, MultiEngineState } from "../src/core/useLiveChartEngine";
import type { useCrosshairSeries } from "../src/hooks/useCrosshairSeries";
import { interpolateAtTime } from "../src/math/interpolate";
import { priceToFraction } from "../src/math/priceScale";
import { basePriceAt } from "../src/math/visibleBase";
import type { CandlePoint, IndicatorPrice, LiveChartPoint, LiveChartSeriesProps, ScrubPointMulti, SeriesConfig } from "../src/types";
import { installMapperRegistry, mapperCount, mapperRunsDuring, runMapperPass } from "./support/mapperRuns";

let mockEngine: MultiEngineState & ChartEngineScroll;
jest.mock("../src/core/useLiveChartSeriesEngine", () => {
  const actual = jest.requireActual("../src/core/useLiveChartSeriesEngine");
  return {
    ...actual,
    useLiveChartSeriesEngine: (config: object) => (mockEngine = actual.useLiveChartSeriesEngine(config)),
  };
});
let mockPadding: ChartPadding;
let mockCrosshair: ReturnType<typeof useCrosshairSeries>;
jest.mock("../src/hooks/useCrosshairSeries", () => {
  const actual = jest.requireActual("../src/hooks/useCrosshairSeries");
  return {
    ...actual,
    useCrosshairSeries: (...args: unknown[]) => {
      mockPadding = args[1] as ChartPadding;
      return (mockCrosshair = actual.useCrosshairSeries(...args));
    },
  };
});
/** Prices converted to axis units: what the scale costs. */
let mockConverted = 0;
jest.mock("../src/math/priceScale", () => {
  const actual = jest.requireActual("../src/math/priceScale");
  return {
    ...actual,
    toAxisUnits: (...args: unknown[]) => {
      mockConverted++;
      return actual.toAxisUnits(...args);
    },
  };
});
const mockPulse = jest.fn();
jest.mock("../src/components/updatePulse", () => ({
  ...jest.requireActual("../src/components/updatePulse"),
  startUpdatePulse: () => mockPulse(),
}));
const mockLine = jest.fn<void, [LiveChartPoint[]]>();
jest.mock("../src/math/referenceLineSeries", () => {
  const actual = jest.requireActual("../src/math/referenceLineSeries");
  return {
    ...actual,
    buildReferenceLineSeriesPoints: (...args: unknown[]) => {
      mockLine(args[0] as LiveChartPoint[]);
      return actual.buildReferenceLineSeriesPoints(...args);
    },
  };
});

// The real frame callbacks and mappers against a clock the test moves, as in quietCharts.
const callbacks = new Map<number, (frame: object) => void>();
const active = new Set<number>();
let animationFrames: ((time: number) => void)[] = [];
installMapperRegistry();
Object.assign(globalThis, {
  _frameCallbackRegistry: {
    registerFrameCallback: (callback: () => void, id: number) => callbacks.set(id, callback),
    unregisterFrameCallback: (id: number) => {
      callbacks.delete(id);
      active.delete(id);
    },
    manageStateFrameCallback: (id: number, on: boolean) => {
      if (on) active.add(id);
      else active.delete(id);
    },
  },
  _getAnimationTimestamp: () => now,
});
const START = 1_700_000_000_000;
let now = START;
beforeEach(() => {
  now = START;
  animationFrames = [];
  mockPulse.mockClear();
  mockLine.mockClear();
  jest.spyOn(Date, "now").mockImplementation(() => now);
  jest.spyOn(globalThis, "requestAnimationFrame").mockImplementation((step) => animationFrames.push(step));
});
afterEach(() => jest.restoreAllMocks());

/** How many of the next frames made at least one mapper run. */
function busyFrames(frames: number): number {
  let busy = 0;
  for (let i = 0; i < frames; i++) {
    now += 1000 / 60;
    const ran = mapperRunsDuring(() => {
      const due = animationFrames;
      animationFrames = [];
      for (const step of due) step(now);
      for (const id of active) callbacks.get(id)!({ timestamp: now, timeSincePreviousFrame: 1000 / 60 });
      runMapperPass(1);
    });
    if (ran > 0) busy++;
  }
  return busy;
}
const pass = (frames: number) => act(async () => { busyFrames(frames); });

const seconds = START / 1000;
const POINTS = 1000;
const history = (start: number, growth: number, step: number): LiveChartPoint[] =>
  Array.from({ length: POINTS }, (_, i) => ({
    time: seconds - (POINTS - 1 - i) * step,
    value: start * Math.exp((growth * i) / POINTS) * (1 + 0.01 * Math.sin(i / 9)),
  }));
const line = (id: string, start: number, growth: number, step = 1): SeriesConfig => {
  const data = history(start, growth, step);
  return { id, data, value: data[POINTS - 1].value, color: "#3b82f6" };
};
const pair = (step = 1) => [line("btc", 97_000, 0.5, step), { ...line("sol", 180, -0.4, step), base: 1 }];
const candles = (step: number): CandlePoint[] =>
  history(3400, 0.6, step).map(({ time, value }, i) => ({
    time, open: value, high: value * 1.004, low: value * 0.996, close: value * (i % 2 ? 1.002 : 0.998), volume: 5,
  }));

const VISIBLE = { mode: "percentage", base: "visible" } as const;
const STILL = { pulse: false };

async function show(series: SharedValue<SeriesConfig[]>, props: Partial<LiveChartSeriesProps> = {}, children?: ReactNode) {
  const chart = (extra: Partial<LiveChartSeriesProps>, content = children): ReactElement => (
    <LiveChartSeries series={series} timeWindow={120} timeScroll zoom dot={STILL} priceScale={VISIBLE} {...extra}>
      {content}
    </LiveChartSeries>
  );
  const view = await render(chart(props));
  await act(async () => {
    mockEngine.canvasWidth.set(400);
    mockEngine.canvasHeight.set(300);
  });
  await pass(150);
  return { update: (extra: Partial<LiveChartSeriesProps>, content?: ReactNode) => view.rerender(chart(extra, content)) };
}
const left = () => mockEngine.timestamp.get() - mockEngine.displayWindow.get();
/** Where each line enters the screen. */
const starts = () => mockEngine.series.get().map((item) => interpolateAtTime(item.data, left())!);
const move = async (viewEnd: number | null, viewWindow: number | null = null) => {
  await act(async () => {
    mockEngine.viewEnd.set(viewEnd);
    mockEngine.viewWindow.set(viewWindow);
  });
};
const addPrice = (series: SharedValue<SeriesConfig[]>, factor = 1.01) =>
  act(async () => {
    series.set(series.get().map((item) => {
      const value = item.value * factor;
      return { ...item, value, data: [...item.data, { time: now / 1000, value }] };
    }));
  });

describe("the start of the screen", () => {
  it.each([["percentage", 0], ["indexedTo100", 100]] as const)("is where all lines meet on a %s axis", async (mode, level) => {
    const series = makeMutable(pair());
    const [btc, sol] = series.get().map(({ data }) => data.map(({ value }) => value));
    await show(series, { priceScale: { mode, base: "visible" } });
    const meets = () => {
      for (const value of starts()) expect(value).toBeCloseTo(level, 8);
    };
    meets();
    // Far behind the first point, which the default measures from.
    expect(mockEngine.series.get()[0].value).toBeLessThan(level + 10);
    const atLiveEdge = mockEngine.series.get()[0].base;

    await move(seconds - 400);
    await pass(1);
    meets();
    expect(mockEngine.series.get()[0].base).not.toBeCloseTo(atLiveEdge!);

    await move(seconds - 400, 30);
    await pass(1);
    expect(mockEngine.displayWindow.get()).toBe(30);
    meets();

    await move(null);
    await pass(5);
    await addPrice(series);
    await pass(1);
    meets();
    await pass(200);
    meets();
    expect(series.get().map(({ data }) => data.slice(0, POINTS).map(({ value }) => value))).toEqual([btc, sol]);
  });

  it("lines up candles by their opens", async () => {
    const all = candles(1);
    const eth: SeriesConfig = { id: "eth", data: [], value: all[POINTS - 1].close, candles: all.slice(0, -1), liveCandle: all[POINTS - 1], candleWidth: 1 };
    await show(makeMutable([line("btc", 97_000, 0.5), eth]));
    await move(seconds - 400);
    await pass(1);
    const drawn = mockEngine.series.get()[1];
    const first = drawn.candles!.find(({ time }) => time >= left())!;
    expect(first.time).toBe(seconds - 520);
    expect(first.open).toBeCloseTo(0);
    expect(first.close).not.toBeCloseTo(0);
    expect(drawn.liveCandle!.open).toBeCloseTo((all[POINTS - 1].open / drawn.base! - 1) * 100);
  });

  it("belongs to the window it is drawn with, in every frame", async () => {
    const series = makeMutable(pair());
    await show(series);
    let seen = 0;
    for (let i = 0; i < 60; i++) {
      await act(async () => {
        mockEngine.viewEnd.set(seconds - i * 5);
        if (i % 3 === 0) series.modify((all) => { "worklet"; all[0].data[700].value *= 1.1; return all; });
        busyFrames(1);
      });
      for (const [k, { base }] of mockEngine.series.get().entries()) {
        expect(base).toBe(basePriceAt(series.get()[k], left()));
        seen++;
      }
    }
    expect(seen).toBe(120);
  });

  it("moves a static chart in its one frame", async () => {
    const series = makeMutable(pair());
    await show(series, { static: true });
    expect(active.size).toBe(0);
    for (const value of starts()) expect(value).toBeCloseTo(0);
    expect(mockEngine.series.get()[0].value).toBeLessThan(10);
    await act(async () => { series.set(series.get().map((item) => ({ ...item, data: item.data.map((point) => ({ ...point, value: point.value * 2 })) }))); });
    for (const value of starts()) expect(value).toBeCloseTo(0);
    // Axis labels finish their fades.
    await pass(60);
    expect(busyFrames(60)).toBe(0);
  });

  it("is dropped, or taken up, in one step", async () => {
    const series = makeMutable([line("btc", 97_000, 0.5)]);
    const { update } = await show(series);
    await update({ priceScale: { mode: "percentage" } });
    await pass(1);
    const { value } = mockEngine.series.get()[0];
    expect(value).toBeGreaterThan(50);
    expect(mockEngine.displaySeriesValues.get()[0]).toBeCloseTo(value);
    expect(mockEngine.displayMax.get()).toBeGreaterThan(value);
    await update({ priceScale: VISIBLE });
    await pass(1);
    expect(mockEngine.series.get()[0].value).toBeLessThan(10);
    expect(mockEngine.displayMax.get()).toBeLessThan(15);
  });
});

describe("changing the units", () => {
  const PRICE = "linear";
  const FIRST = "percentage";
  const INDEX = { mode: "indexedTo100", base: "visible" } as const;
  const range = () => [mockEngine.displayMin.get(), mockEngine.displayMax.get(), ...mockEngine.displaySeriesValues.get()];
  it.each([
    ["prices", PRICE, "the left edge", VISIBLE],
    ["the left edge", VISIBLE, "prices", PRICE],
    ["prices", PRICE, "the first point", FIRST],
    ["the first point", FIRST, "prices", PRICE],
    ["the first point", FIRST, "the left edge", VISIBLE],
    ["percentages", VISIBLE, "an index", INDEX],
    ["an index", INDEX, "percentages", VISIBLE],
  ] as const)("from %s (%j) to %s redraws the axis at once", async (_from, before, _to, after) => {
    const series = makeMutable(pair());
    const props = { paused: true };
    const { update } = await show(series, { ...props, priceScale: before }, <MovingAverage period={9} />);
    const old = [...active].map((id) => callbacks.get(id)!);
    await update({ ...props, priceScale: after }, <MovingAverage period={9} />);
    // On a phone the old frame callback can still run after the render that replaced it.
    await act(async () => {
      for (const callback of old) callback({ timestamp: now, timeSincePreviousFrame: 1000 / 60 });
      runMapperPass(1);
    });
    await pass(3);
    const soon = range();
    const drawn = mockEngine.series.get().map(({ data }) => data[data.length - 1].value);
    await pass(300);
    const settled = range();
    const height = settled[1] - settled[0];
    soon.forEach((value, i) => expect(Math.abs(value - settled[i])).toBeLessThan(height / 100));
    expect(drawn).toEqual(mockEngine.series.get().map(({ data }) => data[data.length - 1].value));
    // The numbers of the new units, not converted points kept from the old ones.
    if (after === INDEX) for (const value of starts()) expect(value).toBeCloseTo(100);
    if (after === VISIBLE) for (const value of starts()) expect(value).toBeCloseTo(0);
  });
});

it("shows the same numbers in the tooltip, `onScrub`, the dots and the lines", async () => {
  const series = makeMutable(pair());
  const onScrub = jest.fn<void, [ScrubPointMulti | null]>();
  await show(series, { onScrub, scrub: { seriesTooltip: true }, timeScroll: false });
  await move(seconds - 400);
  await pass(150);
  const plot = { left: 12, width: 400 - 12 - 44 };
  const timeAt = (x: number) => left() + ((x - plot.left) / plot.width) * mockEngine.displayWindow.get();
  const { handlers } = mockCrosshair.gesture as unknown as {
    handlers: { onStart: (event: { x: number; y: number }) => void };
  };
  const hold = async (x: number) => {
    await act(async () => {
      handlers.onStart({ x, y: 80 });
      runMapperPass(3);
    });
    return onScrub.mock.lastCall![0]!;
  };
  const atStart = await hold(plot.left);
  expect(atStart.time).toBeCloseTo(left());
  for (const { value } of atStart.seriesValues) expect(value).toBeCloseTo(0);

  const middle = await hold(200);
  const priced = series.get().map((item) =>
    (interpolateAtTime(item.data, middle.time)! / basePriceAt(item, left()) - 1) * 100);
  expect(middle.time).toBeLessThan(timeAt(400));
  expect(middle.seriesValues.map(({ value }) => value)).toEqual(priced.map((value) => expect.closeTo(value, 6)));
  expect(mockCrosshair.tooltipLayout.get().perSeries!.pills.map(({ value }) => value))
    .toEqual(priced.map((value) => `${value > 0 ? "+" : ""}${value.toFixed(2)}%`));
  // The dot sits on the first line where the finger is.
  const [min, max] = [mockEngine.displayMin.get(), mockEngine.displayMax.get()];
  expect(mockCrosshair.scrubDotY.get()).toBeCloseTo(12 + priceToFraction(priced[0], min, max) * (300 - 12 - 28));
  // Dots and value labels use these, at the right edge while scrolled back.
  series.get().forEach((item, i) => {
    const end = (item.data.find(({ time }) => time === seconds - 400)!.value / basePriceAt(item, left()) - 1) * 100;
    expect(mockEngine.displaySeriesValues.get()[i]).toBeCloseTo(end);
  });
});

describe("rest", () => {
  const DAY = 86_400;
  it.each([
    ["a day of lines", () => pair(600), { timeWindow: DAY }],
    ["candles", (): SeriesConfig[] => [{ id: "c", data: [], value: 1, candles: candles(900), candleWidth: 900 }, line("btc", 97_000, 0.5, 900)], { timeWindow: DAY }],
  ])("comes for %s", async (_, series, props) => {
    await show(makeMutable(series()), props);
    mockConverted = 0;
    expect(busyFrames(60)).toBe(0);
    // Only the last price of each series, which can be edited without a notification.
    expect(mockConverted).toBeLessThanOrEqual(60 * 4);
  });

  it("costs a chart that is scrolled back nothing while its clock runs", async () => {
    await show(makeMutable(pair()));
    await move(seconds - 400);
    await pass(200);
    const { data } = mockEngine.series.get()[0];
    const changed = jest.fn();
    mockEngine.series.addListener(-1, changed);
    await pass(60);
    expect(changed).not.toHaveBeenCalled();
    expect(mockEngine.series.get()[0].data).toBe(data);
  });

  it("lets a paused chart sleep, with indicators, and an edit in place wakes it", async () => {
    const series = makeMutable(pair());
    await show(series, { paused: true, autoSleep: true }, <><MovingAverage period={5} /><Rsi /></>);
    const settled = () => {
      expect(busyFrames(60)).toBe(0);
      expect(animationFrames).toHaveLength(0);
    };
    await pass(200);
    settled();
    const before = mockEngine.series.get()[0].base!;
    await act(async () => {
      series.modify((all) => {
        "worklet";
        for (const point of all[0].data) point.value *= 2;
        return all;
      });
    });
    await pass(200);
    settled();
    expect(mockEngine.series.get()[0].base).toBeCloseTo(before * 2);
    for (const value of starts()) expect(value).toBeCloseTo(0);
    await move(seconds - 400);
    await pass(200);
    settled();
    for (const value of starts()) expect(value).toBeCloseTo(0);
  });
});

it("starts no pulse for a reference that moves", async () => {
  const series = makeMutable(pair());
  await show(series, { dot: undefined });
  const { base } = mockEngine.series.get()[0];
  await pass(120);
  expect(mockEngine.series.get()[0].base).not.toBe(base);
  expect(mockPulse).not.toHaveBeenCalled();
  await addPrice(series);
  expect(mockPulse).toHaveBeenCalledTimes(2);
});

describe("cost", () => {
  /** Prices converted in each phase. */
  async function measure(priceScale: LiveChartSeriesProps["priceScale"]) {
    const series = makeMutable(pair());
    await show(series, { priceScale });
    const count = async (work: () => Promise<void>) => {
      mockConverted = 0;
      await work();
      return mockConverted;
    };
    const live = await count(async () => {
      for (let i = 0; i < 5; i++) {
        await addPrice(series);
        await pass(60);
      }
    });
    const scroll = await count(async () => {
      for (let i = 1; i <= 60; i++) {
        await move(seconds - i * 5);
        await pass(1);
      }
    });
    return { live, scroll };
  }

  it("touches what is on screen, and only when the edge moves", async () => {
    const first = await measure("percentage");
    const visible = await measure(VISIBLE);
    // 1000 points of each of two series, for each price.
    expect(first.live).toBeGreaterThan(5 * 2 * POINTS);
    expect(first.scroll).toBe(0);
    // About 6 half-pixel steps a second of 120 points and the lead-in, and one per price.
    expect(visible.live).toBeLessThan(5 * 9 * 2 * 160);
    expect(visible.scroll).toBeLessThan(60 * 2 * 160);
    expect(visible.scroll).toBeGreaterThan(0);
  });

  it("adds no mapper, and nothing to a price axis", async () => {
    const mappers = async (priceScale: LiveChartSeriesProps["priceScale"]) => {
      const before = mapperCount();
      await show(makeMutable(pair()), { priceScale });
      return mapperCount() - before;
    };
    mockConverted = 0;
    const linear = await mappers("linear");
    // Nothing to measure on this axis either.
    expect(await mappers({ mode: "linear", base: "visible" })).toBe(linear);
    expect(mockEngine.series.get()[0].value).toBeGreaterThan(90_000);
    expect(mockConverted).toBe(0);
    expect(await mappers(VISIBLE)).toBe(linear);
  });

  it("leaves room for percentages, not for the prices behind them", async () => {
    await show(makeMutable([line("a", 5, 0.1)]), { yAxis: true });
    const right = mockPadding.right;
    await show(makeMutable([line("a", 5_000_000, 0.1)]), { yAxis: true });
    expect(mockPadding.right).toBe(right);
  });

  it("keeps the mode's own reference by default", async () => {
    const values = async (priceScale: LiveChartSeriesProps["priceScale"]) => {
      await show(makeMutable(pair()), { priceScale });
      await move(seconds - 400);
      await pass(1);
      return mockEngine.series.get().map(({ data }) => data.map(({ value }) => value));
    };
    const short = await values("percentage");
    expect(short[0][0]).toBe(0);
    // From `base: 1`.
    expect(short[1][0]).toBeCloseTo(17_900);
    expect(await values({ mode: "percentage" })).toEqual(short);
  });
});

describe("indicators", () => {
  it.each([undefined, "sol"])("cost no more frames than the clock's steps, at the edges of the range (%s)", async (seriesId) => {
    await show(makeMutable(pair()), {}, <Indicator compute={(prices) => prices.map(({ value }) => value * 2)} seriesId={seriesId} />);
    await pass(100);
    let steps = 0;
    mockEngine.timestamp.addListener(-1, () => { steps++; });
    let busy = 0;
    await act(async () => { busy = busyFrames(300); });
    expect(steps).toBeGreaterThan(20);
    expect(busy).toBeLessThanOrEqual(steps + 2);
  });

  it("are calculated from all prices once, and drawn in the units of the axis", async () => {
    const series = makeMutable(pair());
    const compute = jest.fn((prices: IndicatorPrice[]) => prices.map(({ value }) => value));
    await show(series, {}, <Indicator compute={compute} seriesId="sol" />);
    const { data } = series.get()[1];
    const drawn = () => mockLine.mock.lastCall![0];
    const matches = () => {
      const sol = mockEngine.series.get()[1];
      const points = drawn();
      expect(points.length).toBeLessThan(125);
      expect(interpolateAtTime(points, left())).toBeCloseTo(0);
      expect(interpolateAtTime(points, left() + 50)).toBeCloseTo(interpolateAtTime(sol.data, left() + 50)!);
    };
    matches();
    compute.mockClear();
    await move(seconds - 400);
    await pass(150);
    matches();
    expect(compute).not.toHaveBeenCalled();
    await addPrice(series);
    await pass(1);
    expect(compute.mock.lastCall![0].map(({ value }) => value)).toEqual(series.get()[1].data.map(({ value }) => value));
    expect(compute.mock.lastCall![0][0].value).toBe(data[0].value);
  });

  it.each([false, true])("make room in the range, in the same units (static: %s)", async (isStatic) => {
    const twice = (prices: IndicatorPrice[]) => prices.map(({ value }) => value * 2);
    await show(makeMutable(pair()), { static: isStatic }, <Indicator compute={twice} />);
    expect(mockEngine.displayMax.get()).toBeGreaterThan(100);
    expect(mockEngine.displayMax.get()).toBeLessThan(150);
  });
});

it("leaves a drawing at its value on the axis", async () => {
  const drawing = { from: { time: seconds - 80, value: 5 }, to: { time: seconds - 20, value: -5 } };
  const all = JSON.stringify(drawing);
  await show(makeMutable(pair()), {}, <FibonacciLevels {...drawing} />);
  await move(seconds - 40);
  await pass(5);
  expect(JSON.stringify(drawing)).toBe(all);
  for (const value of starts()) expect(value).toBeCloseTo(0);
});
