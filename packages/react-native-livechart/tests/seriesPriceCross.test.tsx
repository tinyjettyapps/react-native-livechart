import { act, render } from "@testing-library/react-native";
import React from "react";
import { makeMutable, type SharedValue } from "react-native-reanimated";

import { LiveChartSeries } from "../src/components/LiveChartSeries";
import type { MultiEngineState } from "../src/core/useLiveChartEngine";
import type { CandlePoint, LiveChartSeriesProps, PriceCrossEvent, ReferenceLine, SeriesConfig } from "../src/types";
import { installMapperRegistry, mapperCount, mapperRunsDuring } from "./support/mapperRuns";

let mockEngine: MultiEngineState;
jest.mock("../src/core/useLiveChartSeriesEngine", () => {
  const actual = jest.requireActual("../src/core/useLiveChartSeriesEngine");
  return {
    ...actual,
    useLiveChartSeriesEngine: (...args: unknown[]) => (mockEngine = actual.useLiveChartSeriesEngine(...args)),
  };
});

// Its frame callbacks never fire: whatever is reported here didn't need the engine.
installMapperRegistry();

const NOW = 1_700_000_000;
/** A coin that started at `start`, was at twice that 10 s ago, and is at `value` now. */
const coin = (id: string, start: number, value: number, more: Partial<SeriesConfig> = {}): SeriesConfig => ({
  id,
  data: [{ time: NOW - 100, value: start }, { time: NOW - 10, value: start * 2 }],
  value,
  ...more,
});
let series: SharedValue<SeriesConfig[]>;
beforeEach(() => {
  series = makeMutable([coin("BTC", 100, 99), coin("ETH", 10, 9)]);
});
const chart = (referenceLines?: ReferenceLine[], props: Partial<LiveChartSeriesProps> = {}) => (
  <LiveChartSeries series={series} nowOverride={NOW} referenceLines={referenceLines} {...props} />
);
/** Gives coins a new price, as a feed does that replaces the array. */
const trade = (prices: Record<string, number>) =>
  act(async () => series.set(series.get().map((item) => ({ ...item, value: prices[item.id] ?? item.value }))));
/** A callback and what it was told, as "BTC up 100 at 101". */
function recorder() {
  const told: string[] = [];
  const onCross = ({ seriesId, direction, value, price }: PriceCrossEvent) =>
    void told.push(`${seriesId} ${direction} ${value} at ${Number(price.toFixed(6))}`);
  return { told, onCross };
}

describe("onCross on LiveChartSeries", () => {
  it.each<[string, Partial<LiveChartSeriesProps>, Partial<ReferenceLine>]>([
    ["a live chart", {}, {}],
    ["a paused chart", { paused: true }, {}],
    ["a static chart", { static: true }, {}],
    ["a sleeping chart", { paused: true, autoSleep: true }, {}],
    ["a chart that may not draw", { isFrameLoopActive: makeMutable(false) }, {}],
    ["a loading chart", { loading: true }, {}],
    ["a line that is off screen", { maxValue: 50 }, { excludeFromRange: true, offAxis: "hide" }],
  ])("names the coin that crossed on %s", async (_, props, line) => {
    const { told, onCross } = recorder();
    await render(chart([{ value: 100, ...line, onCross }], props));
    await trade({ BTC: 99.5, ETH: 9.5 });
    expect(told).toEqual([]);
    await trade({ BTC: 101 });
    await trade({ BTC: 100 });
    await trade({ BTC: 102 });
    expect(told).toEqual(["BTC up 100 at 101"]);
    await trade({ BTC: 99, ETH: 500 });
    expect(told.slice(1)).toEqual(["BTC down 100 at 99", "ETH up 100 at 500"]);
  });

  it("notices every price written in place, also two within a frame", async () => {
    const { told, onCross } = recorder();
    await render(chart([{ value: 100, onCross }]));
    const write = (price: number) => series.modify((items) => {
      items[0].value = price;
      return items;
    });
    await act(async () => {
      write(101);
      write(98);
    });
    expect(told).toEqual(["BTC up 100 at 101", "BTC down 100 at 98"]);
  });

  it("still fires for a hidden coin", async () => {
    const { told, onCross } = recorder();
    await render(chart([{ value: 100, onCross }]));
    await act(async () => series.set(series.get().map((item) => ({ ...item, visible: false }))));
    await trade({ BTC: 101 });
    await act(async () => series.set(series.get().map((item) => ({ ...item, visible: true }))));
    expect(told).toEqual(["BTC up 100 at 101"]);
  });

  it("doesn't mix up coins that change places, come or go", async () => {
    const { told, onCross } = recorder();
    await render(chart([{ value: 100, onCross }]));
    const [btc, eth] = series.get();
    const list = (...items: SeriesConfig[]) => act(async () => series.set(items));
    await list({ ...eth, value: 150 }, btc);
    expect(told).toEqual(["ETH up 100 at 150"]);
    await list(btc, { ...eth, value: 150 });
    await list(coin("SOL", 1, 5), btc, { ...eth, value: 150 });
    await list({ ...eth, value: 150 });
    // Back at another price: nobody saw it cross.
    await list({ ...eth, value: 150 }, { ...btc, value: 200 }, coin("SOL", 1, 300));
    expect(told).toHaveLength(1);
    await list({ ...eth, value: 150 }, { ...btc, value: 90 }, coin("SOL", 1, 300));
    expect(told.slice(1)).toEqual(["BTC down 100 at 90"]);
  });

  it("fires for the price, never for the line", async () => {
    const { told, onCross } = recorder();
    const line = { id: "a", value: 100, onCross };
    const view = await render(chart([line]));
    await view.rerender(chart([{ id: "b", value: 200, onCross }, { ...line, value: 98 }]));
    await trade({ BTC: 99.2 });
    expect(told).toEqual([]);
    await trade({ BTC: 97 });
    expect(told).toEqual(["BTC down 98 at 97"]);
  });

  it("calls the callback of the last render", async () => {
    const stale = jest.fn();
    const { told, onCross } = recorder();
    const view = await render(chart([{ value: 100, onCross: stale }]));
    await view.rerender(chart([{ value: 100, onCross }]));
    await trade({ BTC: 101 });
    expect(told).toHaveLength(1);
    expect(stale).not.toHaveBeenCalled();
  });
});

describe("a line on a percentage axis", () => {
  it.each([["percentage", 5], ["indexedTo100", 105]] as const)("is compared with each coin's own %s", async (priceScale, value) => {
    const { told, onCross } = recorder();
    await render(chart([{ value, onCross }], { priceScale }));
    // 5% is 105 for the one and 10.5 for the other.
    await trade({ BTC: 104, ETH: 10.4 });
    expect(told).toEqual([]);
    await trade({ ETH: 10.6 });
    await trade({ BTC: 110 });
    expect(told).toEqual([`ETH up ${value} at ${value + 1}`, `BTC up ${value} at ${value + 5}`]);
  });

  it("uses the coin's own base, and the open of its first candle", async () => {
    const { told, onCross } = recorder();
    const candles: CandlePoint[] = [{ time: NOW - 60, open: 50, high: 60, low: 40, close: 45 }];
    series.set([coin("BTC", 100, 201, { base: 200 }), coin("ETH", 10, 50, { candles, candleWidth: 60 })]);
    await render(chart([{ value: 10, onCross }], { priceScale: "percentage" }));
    await trade({ BTC: 219, ETH: 54 });
    expect(told).toEqual([]);
    await trade({ BTC: 222, ETH: 56 });
    expect(told).toEqual(["BTC up 10 at 11", "ETH up 10 at 12"]);
  });

  it("says nothing when the reference or the scale changes", async () => {
    const { told, onCross } = recorder();
    const line = { value: 5, onCross };
    series.set([coin("BTC", 100, 104)]);
    const view = await render(chart([line], { priceScale: "percentage" }));
    // Older history: +4% is now +108%.
    await act(async () => series.set([coin("BTC", 50, 104)]));
    await act(async () => series.set([coin("BTC", 50, 104, { base: 103 })]));
    // On this scale 104 is far above the line.
    await view.rerender(chart([line], { priceScale: "linear" }));
    await trade({ BTC: 105 });
    await view.rerender(chart([line], { priceScale: "percentage" }));
    await trade({ BTC: 106 });
    expect(told).toEqual([]);
    await trade({ BTC: 109 });
    expect(told).toEqual(["BTC up 5 at 5.825243"]);
  });

  it("measures from the left edge with a visible base, and scrolling never fires", async () => {
    const { told, onCross } = recorder();
    series.set([coin("BTC", 100, 209)]);
    await render(chart([{ value: 5, onCross }], { priceScale: { mode: "percentage", base: "visible" }, timeWindow: 10 }));
    // At the edge, 10 s ago, it was at 200.
    await act(async () => {
      mockEngine.timestamp.set(NOW);
      mockEngine.displayWindow.set(10);
    });
    await trade({ BTC: 209.5 });
    // Scrolled to where it was at 100, and the same price is +109%.
    await act(async () => mockEngine.timestamp.set(NOW - 90));
    await trade({ BTC: 209 });
    await act(async () => mockEngine.timestamp.set(NOW));
    await trade({ BTC: 209.5 });
    expect(told).toEqual([]);
    await trade({ BTC: 212 });
    expect(told).toEqual(["BTC up 5 at 6"]);
  });
});

it("costs nothing without onCross, and one listener with it", async () => {
  const plain = await render(chart([{ value: 100 }, { value: 101 }]));
  const mappers = mapperCount();
  const onPrice = mapperRunsDuring(() => series.set([...series.get()]));
  await plain.unmount();

  const ids = (spy: jest.SpyInstance) => spy.mock.calls.map(([id]) => id as number).filter((id) => id <= -3_000_000);
  const add = jest.spyOn(series, "addListener");
  const remove = jest.spyOn(series, "removeListener");
  const onCross = () => {};
  const view = await render(chart([{ value: 100 }, { value: 101 }]));
  expect(ids(add)).toEqual([]);
  await view.rerender(chart([{ value: 100, onCross }, { value: 101, onCross }]));
  await view.rerender(chart([{ value: 100, onCross }, { value: 101, onCross }]));
  expect(ids(add)).toHaveLength(1);
  expect(mapperCount()).toBe(mappers);
  expect(mapperRunsDuring(() => series.set([...series.get()]))).toBe(onPrice);
  await view.unmount();
  expect(ids(remove)).toEqual(ids(add));
});
