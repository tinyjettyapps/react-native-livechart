import { act, render } from "@testing-library/react-native";
import React, { type ReactNode } from "react";
import { makeMutable, type SharedValue } from "react-native-reanimated";

import type { ColoredText } from "../src/components/ColoredTexts";
import { LiveChart } from "../src/components/LiveChart";
import type { SingleEngineState } from "../src/core/useLiveChartEngine";
import type { useCrosshair } from "../src/hooks/useCrosshair";
import { Atr, Stochastic } from "../src/index";
import { averageTrueRange, formatIndicatorValue, stochasticD, stochasticK } from "../src/math/indicators";
import type { CandlePoint, IndicatorPrice, IndicatorValue, LiveChartProps } from "../src/types";
import { installMapperRegistry, runMapperPass } from "./support/mapperRuns";

let mockEngine: SingleEngineState;
jest.mock("../src/core/useLiveChartEngine", () => {
  const actual = jest.requireActual("../src/core/useLiveChartEngine");
  return {
    ...actual,
    useLiveChartEngine: (...args: unknown[]) => (mockEngine = actual.useLiveChartEngine(...args)),
  };
});
let mockCrosshair: ReturnType<typeof useCrosshair>;
jest.mock("../src/hooks/useCrosshair", () => {
  const actual = jest.requireActual("../src/hooks/useCrosshair");
  return {
    ...actual,
    useCrosshair: (...args: unknown[]) => (mockCrosshair = actual.useCrosshair(...args)),
  };
});
let mockTexts: SharedValue<ColoredText[]>[] = [];
jest.mock("../src/components/ColoredTexts", () => ({
  ColoredTexts: ({ texts }: { texts: SharedValue<ColoredText[]> }) => {
    if (!mockTexts.includes(texts)) mockTexts.push(texts);
    return null;
  },
}));
installMapperRegistry();

const priced = (rows: number[][]): IndicatorPrice[] =>
  rows.map(([high, low, value], time) => ({ time, value, open: value, high, low, volume: 1 }));
const line = (values: number[]) => priced(values.map((value) => [value, value, value]));
const rounded = (values: IndicatorValue[], digits: number) =>
  values.map((value) => (value === null ? null : Number(value.toFixed(digits))));
const none = (count: number) => Array.from({ length: count }, () => null);

describe("stochastic formulas", () => {
  // cs-soo.xls from https://chartschool.stockcharts.com, "Stochastic Oscillator (Fast,
  // Slow, and Full)": high, low and close per day. It has no closes for the first 13
  // days, which %K doesn't use; they are 0 here.
  const DAYS = [
    [127.009, 125.3574, 0], [127.6159, 126.1633, 0], [126.5911, 124.9296, 0], [127.3472, 126.0937, 0],
    [128.173, 126.8199, 0], [128.4317, 126.4817, 0], [127.3671, 126.034, 0], [126.422, 124.8301, 0],
    [126.8995, 126.3921, 0], [126.8498, 125.7156, 0], [125.646, 124.5615, 0], [125.7156, 124.5715, 0],
    [127.1582, 125.0689, 0], [127.7154, 126.8597, 127.2876], [127.6855, 126.6309, 127.1781],
    [128.2228, 126.8001, 128.0138], [128.2725, 126.7105, 127.1085], [128.0934, 126.8001, 127.7253],
    [128.2725, 126.1335, 127.0587], [127.7353, 125.9245, 127.3273], [128.77, 126.9891, 128.7103],
    [129.2873, 127.8148, 127.8745], [130.0633, 128.4715, 128.5809], [129.1182, 128.0641, 128.6008],
    [129.2873, 127.6059, 127.9342], [128.4715, 127.596, 128.1133], [128.0934, 126.999, 127.596],
    [128.6506, 126.8995, 127.596], [129.1381, 127.4865, 128.6904], [128.6406, 127.397, 128.2725],
  ];
  const PUBLISHED = [
    70.4382, 67.6089, 89.2021, 65.8106, 81.7477, 64.5238, 74.5298, 98.5814, 70.1045, 73.0561, 73.4178,
    61.2313, 60.9563, 40.3861, 40.3861, 66.8285, 56.7314,
  ];

  it("matches a published 14-period %K, day by day", () => {
    const values = stochasticK(priced(DAYS), 14, 1);
    expect(values.slice(0, 13)).toEqual(none(13));
    values.slice(13).forEach((value, i) => expect(Math.abs(value! - PUBLISHED[i])).toBeLessThan(0.002));
  });

  // That spreadsheet stops at %K, so %D and the smoothing are checked against the
  // definition written out, on prices that repeat often enough to have ties.
  const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  function reference(prices: IndicatorPrice[], period: number, smoothK: number, smoothD: number, i: number) {
    const raw = (at: number) => {
      const recent = prices.slice(at - period + 1, at + 1);
      const low = Math.min(...recent.map((price) => price.low));
      const high = Math.max(...recent.map((price) => price.high));
      return high === low ? 50 : (100 * (prices[at].value - low)) / (high - low);
    };
    const last = (count: number, read: (at: number) => number) => (at: number) =>
      average(Array.from({ length: count }, (_, back) => read(at - back)));
    const k = last(smoothK, raw);
    const d = last(smoothD, k);
    return {
      k: i >= period + smoothK - 2 ? k(i) : null,
      d: i >= period + smoothK + smoothD - 3 ? d(i) : null,
    };
  }

  it.each([[14, 1, 3], [14, 3, 3], [5, 4, 2], [1, 1, 1]])(
    "follows the definition with periods %d, %d and %d",
    (period, smoothK, smoothD) => {
      const prices = priced(
        Array.from({ length: 80 }, (_, i) => {
          const value = 100 + ((i * i * 7) % 11) - (i > 40 ? i / 2 : 0);
          return [value + (i % 3), value - (i % 4), value];
        }),
      );
      const expected = prices.map((_, i) => reference(prices, period, smoothK, smoothD, i));
      expect(rounded(stochasticK(prices, period, smoothK), 8)).toEqual(rounded(expected.map(({ k }) => k), 8));
      expect(rounded(stochasticD(prices, period, smoothK, smoothD), 8)).toEqual(
        rounded(expected.map(({ d }) => d), 8),
      );
    },
  );

  it("starts at the first price that has enough before it", () => {
    const prices = line([1, 2, 3, 4, 5, 6, 7]);
    expect(stochasticK(prices, 4, 2)).toEqual([...none(4), 100, 100, 100]);
    expect(stochasticD(prices, 4, 2, 3)).toEqual([...none(6), 100]);
    expect(stochasticD(prices.slice(0, 6), 4, 2, 3)).toEqual(none(6));
    expect(stochasticK([], 4, 2)).toEqual([]);
  });

  it("rests in the middle while the price is flat", () => {
    const prices = line([5, 5, 5, 5, 5]);
    expect(stochasticK(prices, 2, 1)).toEqual([null, 50, 50, 50, 50]);
    expect(stochasticD(prices, 2, 1, 3)).toEqual([...none(3), 50, 50]);
  });

  it("reads exactly 0 at the low, whatever came before", () => {
    const prices = line([50, 80, 61.3, 70.7, 66.1, 40, 30, 20, 10]);
    expect(formatIndicatorValue(stochasticD(prices, 3, 1, 3).at(-1)!)).toBe("0.00");
  });
});

describe("average true range formula", () => {
  // cs-atr.xls from https://chartschool.stockcharts.com, "Average True Range (ATR)".
  const DAYS = [
    [48.7, 47.79, 48.16], [48.72, 48.14, 48.61], [48.9, 48.39, 48.75], [48.87, 48.37, 48.63],
    [48.82, 48.24, 48.74], [49.05, 48.635, 49.03], [49.2, 48.94, 49.07], [49.35, 48.86, 49.32],
    [49.92, 49.5, 49.91], [50.19, 49.87, 50.13], [50.12, 49.2, 49.53], [49.66, 48.9, 49.5],
    [49.88, 49.43, 49.75], [50.19, 49.725, 50.03], [50.36, 49.26, 50.31], [50.57, 50.09, 50.52],
    [50.65, 50.3, 50.41], [50.43, 49.21, 49.34], [49.63, 48.98, 49.37], [50.33, 49.61, 50.23],
    [50.29, 49.2, 49.2375], [50.17, 49.43, 49.93], [49.32, 48.08, 48.43], [48.5, 47.64, 48.18],
    [48.3201, 41.55, 46.57], [46.8, 44.2833, 45.41], [47.8, 47.31, 47.77], [48.39, 47.2, 47.72],
    [48.66, 47.9, 48.62], [48.79, 47.7301, 47.85],
  ];

  it("matches a published 14-period ATR, day by day", () => {
    expect(rounded(averageTrueRange(priced(DAYS), 14), 4)).toEqual([
      ...none(13), 0.555, 0.5939, 0.5858, 0.5689, 0.6155, 0.6179, 0.6424, 0.6743, 0.6928, 0.7754, 0.7815,
      1.2092, 1.3026, 1.3803, 1.3667, 1.3362, 1.3165,
    ]);
  });

  it("has no value before the period is full", () => {
    expect(averageTrueRange(priced(DAYS.slice(0, 13)), 14)).toEqual(none(13));
    expect(averageTrueRange([], 14)).toEqual([]);
  });

  it("counts the gap from the last close, and on the first price only its range", () => {
    // Ranges 2, then 10 up from the close at 10, then 12 down from the close at 20.
    expect(averageTrueRange(priced([[11, 9, 10], [20, 19, 20], [9, 8, 8]]), 1)).toEqual([2, 10, 12]);
  });

  it("averages the changes of a line and is 0 while it is flat", () => {
    expect(averageTrueRange(line([10, 14, 12]), 2)).toEqual([null, 2, 2]);
    expect(averageTrueRange(line([5, 5, 5]), 2)).toEqual([null, 0, 0]);
  });
});

describe("in a chart", () => {
  const bar = (time: number, high: number, low: number, close: number): CandlePoint => ({
    time, open: low, high, low, close,
  });
  const candles = makeMutable<CandlePoint[]>([]);
  const liveCandle = makeMutable<CandlePoint | null>(null);
  const data = makeMutable([{ time: 905, value: 100 }, { time: 915, value: 110 }, { time: 925, value: 104 }]);
  const chart = (children: ReactNode, props: Partial<LiveChartProps>) => (
    <LiveChart
      data={data} value={makeMutable(115)} mode="candle" candles={candles} liveCandle={liveCandle}
      candleWidth={10} timeWindow={40} nowOverride={940}
      insets={{ left: 20, right: 60, top: 10, bottom: 30 }} {...props}
    >
      {children}
    </LiveChart>
  );
  async function show(children: ReactNode, props: Partial<LiveChartProps> = {}) {
    await render(chart(children, props));
    await act(async () => {
      mockEngine.canvasWidth.set(480);
      mockEngine.canvasHeight.set(400);
      mockEngine.timestamp.set(940);
      mockEngine.displayWindow.set(40);
      runMapperPass(3);
    });
  }
  const texts = () => mockTexts.flatMap((all) => all.get());
  const words = () => texts().map(({ text }) => text);
  /** 10 px per second from x = 20. */
  async function holdAt(time: number) {
    const { handlers } = mockCrosshair.gesture as unknown as {
      handlers: { onStart: (event: { x: number; y: number }) => void };
    };
    await act(async () => {
      handlers.onStart({ x: 20 + (time - 900) * 10, y: 80 });
      runMapperPass(3);
    });
  }

  beforeEach(() => {
    mockTexts = [];
    candles.set([bar(900, 110, 90, 100), bar(910, 120, 100, 105), bar(920, 130, 110, 125)]);
    liveCandle.set(bar(930, 130, 110, 115));
  });

  it("shows both stochastic lines with its settings and levels, latest and under the crosshair", async () => {
    await show(<Stochastic period={2} smoothD={2} color="blue" signalColor="orange" />);
    // %K is 50, 83.33 and 25 from the second candle on.
    expect(words()).toEqual(expect.arrayContaining(["Stoch 2 1 2", "25.00", "54.17", "20", "80"]));
    await holdAt(925);
    expect(texts()).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: "83.33", color: "blue" }),
      expect.objectContaining({ text: "66.67", color: "orange" }),
    ]));
  });

  it("names both stochastic lines and the ATR in onScrub", async () => {
    jest.useFakeTimers();
    const onScrub = jest.fn();
    await show(<><Stochastic period={2} smoothD={2} /><Atr period={2} /></>, { onScrub });
    await holdAt(925);
    await act(async () => jest.runOnlyPendingTimers());
    jest.useRealTimers();
    const { indicators } = onScrub.mock.lastCall![0];
    expect(indicators.map(({ label }: { label: string }) => label)).toEqual(["%K", "%D", "ATR 2"]);
    // Ranges of 20, 20 and 25, the last one from the close at 105.
    expect(indicators.map(({ value }: { value: number }) => value.toFixed(2))).toEqual(["83.33", "66.67", "22.50"]);
  });

  it("calculates again when a candle is edited in place", async () => {
    await show(<><Stochastic period={2} smoothD={1} /><Atr period={2} /></>);
    expect(words()).toEqual(expect.arrayContaining(["ATR 2", "21.25"]));
    await act(async () => {
      candles.modify((all) => {
        "worklet";
        all[2].low = 80;
        return all;
      });
      runMapperPass(3);
    });
    // %K is 35 / 50 now, and the third range 50.
    expect(words()).toEqual(expect.arrayContaining(["70.00", "27.50"]));
  });

  it("reads a line's values as highs and lows", async () => {
    await show(<><Stochastic period={3} smoothD={1} /><Atr period={3} /></>, { mode: "line" });
    // 104 between 100 and 110, and changes of 0, 10 and 6.
    expect(words()).toEqual(expect.arrayContaining(["40.00", "5.33"]));
  });
});
