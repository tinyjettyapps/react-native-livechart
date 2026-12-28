import { act, render } from "@testing-library/react-native";
import React, { type ReactNode } from "react";
import { makeMutable } from "react-native-reanimated";

import { MovingAverage } from "../src/components/Indicator";
import { LiveChart } from "../src/components/LiveChart";
import type { ChartEngineScroll, SingleEngineState } from "../src/core/useLiveChartEngine";
import type { IndicatorReadouts } from "../src/math/indicators";
import type { CandlePoint, LiveChartProps } from "../src/types";
import { installMapperRegistry, mapperCount, mapperRunsDuring, runMapperPass } from "./support/mapperRuns";

let mockEngine: SingleEngineState & ChartEngineScroll;
jest.mock("../src/core/useLiveChartEngine", () => {
  const actual = jest.requireActual("../src/core/useLiveChartEngine");
  return { ...actual, useLiveChartEngine: (config: unknown) => (mockEngine = actual.useLiveChartEngine(config)) };
});
interface CrosshairOptions {
  candles: { get(): CandlePoint[] };
  liveCandle: { get(): CandlePoint | null };
  indicators: { get(): IndicatorReadouts };
}
const mockCrosshair: Partial<CrosshairOptions> = {};
jest.mock("../src/hooks/useCrosshair", () => {
  const actual = jest.requireActual("../src/hooks/useCrosshair");
  return {
    ...actual,
    useCrosshair: (...args: unknown[]) => {
      for (const arg of args) {
        const { candles, liveCandle, indicators } = (arg ?? {}) as CrosshairOptions;
        if (candles) Object.assign(mockCrosshair, { candles, liveCandle });
        if (indicators) mockCrosshair.indicators = indicators;
      }
      return actual.useCrosshair(...args);
    },
  };
});
/** The candles that are drawn, and those whose colors the volume bars take. */
const mockDrawn: Record<"candles" | "volume" | "gaps", { finished: CandlePoint[]; live: CandlePoint | null }> = {
  candles: { finished: [], live: null }, volume: { finished: [], live: null }, gaps: { finished: [], live: null },
};
const mockBuilds = { finished: 0 };
/** Both hooks build finished candles and the forming one apart: the first with no live, the other with an empty list. */
function mockWatch(kind: "candles" | "volume" | "gaps") {
  return (build: (...args: unknown[]) => unknown) => (...args: unknown[]) => {
    const [finished, live] = args as [CandlePoint[], CandlePoint | null];
    if (finished.length > 0) {
      mockDrawn[kind].finished = finished;
      if (kind === "candles") mockBuilds.finished++;
    } else mockDrawn[kind].live = live;
    return build(...args);
  };
}
jest.mock("../src/draw/candle", () => {
  const actual = jest.requireActual("../src/draw/candle");
  return { ...actual, buildCandleGeometry: mockWatch("candles")(actual.buildCandleGeometry) };
});
jest.mock("../src/draw/volume", () => {
  const actual = jest.requireActual("../src/draw/volume");
  return { ...actual, buildVolumeGeometry: mockWatch("volume")(actual.buildVolumeGeometry) };
});
jest.mock("../src/draw/candleGap", () => {
  const actual = jest.requireActual("../src/draw/candleGap");
  return { ...actual, buildCandleGapGeometry: mockWatch("gaps")(actual.buildCandleGapGeometry) };
});
installMapperRegistry();

const START = 1_700_000_000;
const WIDTH = 60;
/** Each a jump up from the last: the drawn opens stay far below the real lows. */
const rising = (count: number) => Array.from({ length: count }, (_, i): CandlePoint => {
  const open = 100 + i * 10;
  return { time: START + i * WIDTH, open, high: open + 5, low: open - 1, close: open + 4, volume: 1 + i };
});
const LIVE: CandlePoint = { time: START + 20 * WIDTH, open: 300, high: 306, low: 299, close: 301, volume: 2 };
const LIVE_PRICE = 301;

async function show(props: Partial<LiveChartProps> = {}, children?: ReactNode) {
  const candles = makeMutable(rising(20));
  const liveCandle = makeMutable<CandlePoint | null>(LIVE);
  const data = makeMutable([{ time: START, value: 100 }]);
  const value = makeMutable(LIVE_PRICE);
  const chart = (more: Partial<LiveChartProps>) => (
    <LiveChart
      data={data} value={value} mode="candle" candles={candles} liveCandle={liveCandle} candleWidth={WIDTH}
      volume static nowOverride={LIVE.time + WIDTH / 2} timeWindow={5 * WIDTH} {...more}
    >
      {children}
    </LiveChart>
  );
  const view = await render(chart(props));
  await act(async () => {
    mockEngine.canvasWidth.set(400);
    mockEngine.canvasHeight.set(300);
    runMapperPass(5);
  });
  const update = async (more: Partial<LiveChartProps>) => {
    await view.rerender(chart(more));
    await act(async () => runMapperPass(5));
  };
  return { candles, liveCandle, update };
}

const isHeikinAshi = (candles: CandlePoint[]) =>
  candles.every(({ open }, i) => i === 0 || open === (candles[i - 1].open + candles[i - 1].close) / 2);

it("draws the candles and colors the volume as Heikin Ashi", async () => {
  await show({ heikinAshi: true });
  for (const { finished, live } of [mockDrawn.candles, mockDrawn.volume]) {
    expect(finished).toHaveLength(20);
    expect(isHeikinAshi([...finished, live!])).toBe(true);
    expect(finished[3].close).toBe((130 + 135 + 129 + 134) / 4);
    expect(finished[3].volume).toBe(4);
    expect(live!.volume).toBe(2);
  }
});

it("keeps the real prices everywhere else", async () => {
  await show(
    { heikinAshi: true, scrub: true, candleGaps: [{ from: START - 600, to: START - 60, kind: "no-trades" }] },
    <MovingAverage period={1} />,
  );
  expect(mockEngine.displayValue.get()).toBe(LIVE_PRICE);
  expect(mockCrosshair.candles!.get()).toEqual(rising(20));
  expect(mockCrosshair.liveCandle!.get()).toEqual(LIVE);
  // An average over one candle is its close.
  const [{ points }] = Object.values(mockCrosshair.indicators!.get());
  expect(points.map((point) => point.value)).toEqual([...rising(20), LIVE].map(({ close }) => close));
  expect(mockDrawn.gaps.finished).toEqual(rising(20));
  // The highest and lowest price of the visible candles, for the extrema labels.
  expect(mockEngine.extremaMinValue.get()).toBe(259);
  expect(mockEngine.extremaMaxValue.get()).toBe(306);
});

it("fits the price range to what is drawn, and back", async () => {
  const { update } = await show();
  const real = mockEngine.displayMin.get();
  await update({ heikinAshi: true });
  const lowest = Math.min(...mockDrawn.candles.finished.filter(({ time }) => time >= LIVE.time - 4.5 * WIDTH).map(({ low }) => low));
  expect(lowest).toBeLessThan(real);
  expect(mockEngine.displayMin.get()).toBeLessThan(lowest);
  // The opens to the left of the screen are lower still, and make no room.
  expect(mockEngine.displayMin.get()).toBeGreaterThan(lowest - 20);
  await update({});
  expect(mockEngine.displayMin.get()).toBe(real);
  expect(mockDrawn.candles.finished).toEqual(rising(20));
});

// In a browser, a write from the JS side goes through at once and the end of a mapper waits its turn.
it("gives the room back when a price arrives while it is switched off", async () => {
  const { liveCandle, update } = await show();
  const real = mockEngine.displayMin.get();
  await update({ heikinAshi: true });
  expect(mockEngine.displayMin.get()).toBeLessThan(real);
  const threads = require("react-native-worklets/lib/module/threads.native");
  const { scheduleOnUI } = threads;
  const waiting: (() => void)[] = [];
  threads.scheduleOnUI = (fn: (...args: unknown[]) => void, ...args: unknown[]) => waiting.push(() => fn(...args));
  await update({});
  await act(async () => { liveCandle.set({ ...LIVE, close: 302 }); runMapperPass(5); });
  threads.scheduleOnUI = scheduleOnUI;
  await act(async () => { waiting.forEach((run) => run()); runMapperPass(5); });
  expect(mockEngine.displayMin.get()).toBe(real);
});

it("makes room for a forming candle whose clock is ahead, and not once it is scrolled away", async () => {
  // It closes far up, so the next one opens far above its own prices.
  const last = { ...rising(20)[19], high: 900, close: 900 };
  const ahead = { time: LIVE.time + 3600, open: 300, high: 306, low: 299, close: 301 };
  const { candles, liveCandle, update } = await show({ heikinAshi: true, timeScroll: true });
  await act(async () => {
    candles.set([...rising(19), last]);
    liveCandle.set(ahead);
    // Only the forming one is in the window.
    mockEngine.timestamp.set(LIVE.time + 3000);
    runMapperPass(5);
  });
  await update({ heikinAshi: true, timeScroll: true, nowOverride: LIVE.time + 3000 });
  expect(mockDrawn.candles.live!.high).toBeGreaterThan(400);
  expect(mockEngine.displayMax.get()).toBeGreaterThan(mockDrawn.candles.live!.high);
  await act(async () => {
    mockEngine.viewEnd.set(START + 10 * WIDTH);
    runMapperPass(5);
  });
  expect(mockEngine.displayMax.get()).toBeLessThan(230);
  const visible = mockDrawn.candles.finished.filter(({ time }) => time >= START + 5 * WIDTH && time <= START + 10 * WIDTH);
  expect(mockEngine.displayMin.get()).toBeLessThan(Math.min(...visible.map(({ low }) => low)));
});

it("goes on across closed hours", async () => {
  const night = 12 * 3600;
  const opens = START + 17 * WIDTH + night;
  const move = <T extends { time: number }>(candle: T) =>
    candle.time < START + 17 * WIDTH ? candle : { ...candle, time: candle.time + night };
  const { candles, liveCandle, update } = await show({ heikinAshi: true });
  await act(async () => {
    candles.set(rising(20).map(move));
    liveCandle.set(move(LIVE));
  });
  await update({
    heikinAshi: true, nowOverride: move(LIVE).time + WIDTH / 2,
    closedHours: [{ from: START + 17 * WIDTH, to: opens }],
  });
  const { finished, live } = mockDrawn.candles;
  expect(isHeikinAshi([...finished, live!])).toBe(true);
  // Without the night they stand side by side, and all of them fit.
  expect(finished[17].time - finished[16].time).toBe(WIDTH);
  const visible = [...finished, live!].filter(({ time }) => time >= live!.time - 4.5 * WIDTH);
  expect(visible).toHaveLength(5);
  expect(mockEngine.displayMin.get()).toBeLessThan(Math.min(...visible.map(({ low }) => low)));
});

it("draws one candle for a price, and notices finished ones edited in place", async () => {
  const { candles, liveCandle } = await show({ heikinAshi: true });
  const { finished } = mockDrawn.candles;
  mockBuilds.finished = 0;
  await act(async () => {
    liveCandle.set({ ...LIVE, close: 302 });
    runMapperPass(3);
  });
  expect(mockBuilds.finished).toBe(0);
  expect(mockDrawn.candles.live!.close).toBe((300 + 306 + 299 + 302) / 4);

  await act(async () => {
    candles.modify((all) => {
      "worklet";
      (all as CandlePoint[])[18] = { ...all[18], close: 250, low: 250 };
      return all;
    });
    runMapperPass(3);
  });
  expect(mockDrawn.candles.finished[17]).toBe(finished[17]);
  expect(mockDrawn.candles.finished[19].open).not.toBe(finished[19].open);
  expect(isHeikinAshi([...mockDrawn.candles.finished, mockDrawn.candles.live!])).toBe(true);
});

it("adds nothing to a chart without it", async () => {
  const { update } = await show();
  const runs = () => mapperRunsDuring(() => mockEngine.timestamp.set(mockEngine.timestamp.get() + 1));
  const [count, off] = [mapperCount(), runs()];
  await update({ heikinAshi: true });
  expect(mapperCount()).toBeGreaterThan(count);
  await update({ heikinAshi: false });
  expect(mapperCount()).toBe(count);
  expect(runs()).toBe(off);
  // A line has no candles to draw.
  await update({ mode: "line" });
  const line = mapperCount();
  await update({ mode: "line", heikinAshi: true });
  expect(mapperCount()).toBe(line);
});
