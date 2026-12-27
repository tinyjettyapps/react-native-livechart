import { act, render } from "@testing-library/react-native";
import React, { type ReactNode } from "react";
import { makeMutable, type SharedValue } from "react-native-reanimated";

import { BollingerBands, Indicator, MovingAverage, Vwap } from "../src/components/Indicator";
import { LiveChart } from "../src/components/LiveChart";
import type { SingleEngineState } from "../src/core/useLiveChartEngine";
import { normalizeClosedHours } from "../src/math/closedHours";
import {
  bollingerBand,
  exponentialAverage,
  simpleAverage,
  updatePrices,
  volumeWeightedAverage,
  type PriceLists,
} from "../src/math/indicators";
import type { CandlePoint, IndicatorPrice, LiveChartPoint, LiveChartProps } from "../src/types";
import { installMapperRegistry, mapperCount, mapperRunsDuring, runMapperPass } from "./support/mapperRuns";

let mockEngine: SingleEngineState;
let mockRanges: SharedValue<Record<string, number[]>>;
jest.mock("../src/core/useLiveChartEngine", () => {
  const actual = jest.requireActual("../src/core/useLiveChartEngine");
  return {
    ...actual,
    useLiveChartEngine: (config: { indicatorRanges: typeof mockRanges }) => {
      mockRanges = config.indicatorRanges;
      mockEngine = actual.useLiveChartEngine(config);
      return mockEngine;
    },
  };
});
const mockBuild = jest.fn();
jest.mock("../src/math/referenceLineSeries", () => {
  const actual = jest.requireActual("../src/math/referenceLineSeries");
  return {
    ...actual,
    buildReferenceLineSeriesPoints: (...args: Parameters<typeof actual.buildReferenceLineSeriesPoints>) => {
      mockBuild(args[0]);
      return actual.buildReferenceLineSeriesPoints(...args);
    },
  };
});
installMapperRegistry();

const priced = (values: number[], change: Partial<IndicatorPrice> = {}): IndicatorPrice[] =>
  values.map((value, i) => ({ time: i, value, open: value, high: value, low: value, volume: 1, ...change }));

describe("formulas", () => {
  it("averages the last prices once there are enough", () => {
    expect(simpleAverage(priced([1, 2, 3, 7]), 3)).toEqual([null, null, 2, 4]);
    expect(simpleAverage(priced([1]), 3)).toEqual([null]);
  });

  it("weighs recent prices more in the exponential average", () => {
    // Starts at 2, then moves half of the way to each price: weight 2 / (3 + 1).
    expect(exponentialAverage(priced([1, 2, 3, 6, 0]), 3)).toEqual([null, null, 2, 4, 2]);
  });

  it("puts bands standard deviations from the average", () => {
    const prices = priced([2, 4, 4, 4, 5, 5, 7, 9]);
    expect(bollingerBand(prices, 8, 2).at(-1)).toBeCloseTo(9);
    expect(bollingerBand(prices, 8, -2).at(-1)).toBeCloseTo(1);
    expect(bollingerBand(prices, 8, 2)[6]).toBeNull();
  });

  it("weighs prices by volume and starts over at midnight UTC", () => {
    const [a, b, c] = priced([10, 20, 50]);
    const prices = [
      { ...a, time: 86_000, volume: 3 },
      { ...b, time: 86_100, volume: 1 },
      { ...c, time: 86_400, high: 70, low: 30, volume: 2 },
    ];
    expect(volumeWeightedAverage(prices)).toEqual([10, 12.5, 50]);
    expect(volumeWeightedAverage(priced([10], { volume: 0 }))).toEqual([null]);
  });
});

const bar = (time: number, close: number, volume?: number): CandlePoint => ({
  time, open: close - 1, high: close + 2, low: close - 2, close, volume,
});

describe("prices", () => {
  it("adds the forming candle, once", () => {
    const candles = [bar(940, 100, 5), bar(950, 102)];
    const lists: PriceLists = { all: [], times: [], formingAt: 0 };
    const read = (live: CandlePoint | null) => {
      updatePrices(lists, candles, live, 10, null);
      expect(lists.times).toEqual([945, 955, 965].slice(0, lists.all.length));
      return lists.all.map(({ time, value, volume }) => [time, value, volume]);
    };
    expect(read(bar(960, 104, 1))).toEqual([[940, 100, 5], [950, 102, 0], [960, 104, 1]]);
    expect(read(bar(950, 103, 1))).toEqual([[940, 100, 5], [950, 103, 1]]);
    expect(read(null)).toHaveLength(2);
  });

  it("gives formulas real times when closed hours are taken off the axis", () => {
    const closed = normalizeClosedHours([{ from: 100, to: 500 }]);
    const lists: PriceLists = { all: [], times: [], formingAt: 0 };
    updatePrices(lists, [{ time: 90, value: 1 }, { time: 110, value: 1 }], null, null, closed);
    const { all, times } = lists;
    expect(all.map(({ time }) => time)).toEqual([90, 510]);
    expect(times).toEqual([90, 110]);
  });
});

describe("in a chart", () => {
  const finished = [bar(900, 100), bar(910, 110), bar(920, 120)];
  const candles = makeMutable(finished);
  const liveCandle = makeMutable<CandlePoint | null>(bar(930, 130));
  const data = makeMutable([{ time: 900, value: 100 }, { time: 935, value: 104 }]);
  const value = makeMutable(130);
  const chart = (children: ReactNode, props: Partial<LiveChartProps> = {}) => (
    <LiveChart
      data={data} value={value} mode="candle" candles={candles} liveCandle={liveCandle}
      candleWidth={10} timeWindow={60} nowOverride={940} {...props}
    >
      {children}
    </LiveChart>
  );
  async function show(children: ReactNode, props?: Partial<LiveChartProps>) {
    const view = await render(chart(children, props));
    await act(async () => {
      mockEngine.canvasWidth.set(400);
      mockEngine.canvasHeight.set(300);
      mockEngine.timestamp.set(940);
      mockEngine.displayWindow.set(60);
      mockEngine.displayMin.set(90);
      mockEngine.displayMax.set(140);
      runMapperPass(1);
    });
    return view;
  }
  const drawn = () =>
    mockBuild.mock.lastCall[0].map(({ time, value: price }: LiveChartPoint) => ({ time, value: price }));
  const ranges = () => Object.values(mockRanges.get());

  beforeEach(() => {
    mockBuild.mockClear();
    candles.set(finished);
    liveCandle.set(bar(930, 130));
  });

  it("draws one value per candle, through the middle of the candles", async () => {
    await show(<MovingAverage period={2} />);
    expect(drawn()).toEqual([
      { time: 915, value: 105 }, { time: 925, value: 115 }, { time: 935, value: 125 },
    ]);
  });

  it("follows the forming candle", async () => {
    await show(<MovingAverage period={2} />);
    await act(async () => {
      liveCandle.set(bar(930, 140));
      runMapperPass(1);
    });
    expect(drawn().at(-1)).toEqual({ time: 935, value: 130 });
  });

  it("reads the points of a line chart", async () => {
    await show(<MovingAverage period={2} />, { mode: "line" });
    expect(drawn()).toEqual([{ time: 935, value: 102 }]);
  });

  it("runs the app's own formula and skips prices without a value", async () => {
    const compute = (prices: IndicatorPrice[]) => prices.map(({ high }, i) => (i === 1 ? null : i === 2 ? NaN : high));
    await show(<Indicator compute={compute} />);
    expect(drawn()).toEqual([{ time: 905, value: 102 }, { time: 935, value: 132 }]);
  });

  it("makes room for its visible part, unless told not to", async () => {
    await show(<Indicator compute={(prices) => prices.map(({ value: price }) => price * 2)} />);
    expect(ranges()).toEqual([[200, 260]]);
    await act(async () => {
      mockEngine.displayWindow.set(20);
      runMapperPass(1);
    });
    expect(ranges()).toEqual([[240, 260]]);

    await show(<Indicator includeInRange={false} compute={(prices) => prices.map(() => 1)} />);
    expect(ranges().flat()).toEqual([]);
  });

  it("gives the room back when the indicator is removed", async () => {
    const view = await show(<BollingerBands period={2} />);
    expect(ranges()).toHaveLength(3);
    await view.rerender(chart(<Vwap />));
    await act(async () => runMapperPass(1));
    expect(ranges().flat()).toEqual([]);
  });

  it("does not calculate again while the chart only moves", async () => {
    const compute = jest.fn((prices: IndicatorPrice[]) => prices.map(({ value: price }) => price));
    await show(<Indicator compute={compute} />);
    compute.mockClear();
    await act(async () => mockEngine.timestamp.set(941));
    expect(compute).not.toHaveBeenCalled();
  });

  it("costs nothing without indicators and two updates per line and frame with one", async () => {
    const plain = await show(null);
    const counts = [mapperCount(), mapperRunsDuring(() => mockEngine.timestamp.set(941))];
    await plain.unmount();
    await show(<MovingAverage />);
    expect(mapperRunsDuring(() => mockEngine.timestamp.set(941)) - counts[1]).toBe(2);
    expect(mapperCount() - counts[0]).toBe(9);
  });

  it("explains itself outside a chart", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    await expect(async () => render(<MovingAverage />)).rejects.toThrow("inside a LiveChart");
  });
});
