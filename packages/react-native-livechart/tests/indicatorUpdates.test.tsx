import { act, render } from "@testing-library/react-native";
import React, { type ReactNode } from "react";
import { makeMutable } from "react-native-reanimated";

import { BollingerBands, Indicator, MovingAverage, Vwap } from "../src/components/Indicator";
import { Atr, Macd, Rsi, Stochastic, Volume } from "../src/components/IndicatorPanel";
import { LiveChart } from "../src/components/LiveChart";
import type { SingleEngineState } from "../src/core/useLiveChartEngine";
import type { VolumeBar } from "../src/draw/volume";
import * as formulas from "../src/math/indicators";
import type { IndicatorFormula, IndicatorMemory, IndicatorReadouts } from "../src/math/indicators";
import type { CandlePoint, IndicatorPrice } from "../src/types";
import { installMapperRegistry, runMapperPass } from "./support/mapperRuns";

let mockEngine: SingleEngineState;
let mockReadouts: { get(): IndicatorReadouts };
jest.mock("../src/core/useLiveChartEngine", () => {
  const actual = jest.requireActual("../src/core/useLiveChartEngine");
  return {
    ...actual,
    useLiveChartEngine: (config: unknown) => (mockEngine = actual.useLiveChartEngine(config)),
  };
});
jest.mock("../src/hooks/useCrosshair", () => {
  const actual = jest.requireActual("../src/hooks/useCrosshair");
  return {
    ...actual,
    useCrosshair: (...args: unknown[]) => {
      const options = args.find((arg) => (arg as { indicators?: unknown })?.indicators) as
        | { indicators: typeof mockReadouts }
        | undefined;
      if (options) mockReadouts = options.indicators;
      return actual.useCrosshair(...args);
    },
  };
});
/** Gets each price as it is made. */
let mockOnPrice: ((price: IndicatorPrice) => void) | null = null;
jest.mock("../src/math/indicators", () => {
  const actual = jest.requireActual("../src/math/indicators");
  return {
    ...actual,
    // Wrapped here, as the worklets that call it keep the one they were made with.
    updatePrices: (...args: Parameters<typeof actual.updatePrices>) => {
      const change = actual.updatePrices(...args);
      if (mockOnPrice && change) ((args[0] as formulas.PriceLists).all).slice(change.same).forEach(mockOnPrice);
      return change;
    },
  };
});
const mockBars = jest.fn();
jest.mock("../src/draw/candleBodyPath", () => {
  const actual = jest.requireActual("../src/draw/candleBodyPath");
  return {
    ...actual,
    buildCandleBodyPath: (...args: Parameters<typeof actual.buildCandleBodyPath>) => {
      mockBars(args[1]);
      return actual.buildCandleBodyPath(...args);
    },
  };
});
installMapperRegistry();

const noise = (seed: number) => () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
/** An hour each, so that VWAP starts again now and then. */
const WIDTH = 3600;
function randomCandle(random: () => number, time: number): CandlePoint {
  const open = 100 + random() * 10;
  const close = 100 + random() * 10;
  return {
    time, open, close, volume: random() * 5,
    high: Math.max(open, close) + random(), low: Math.min(open, close) - random(),
  };
}

const FORMULAS: Record<string, IndicatorFormula> = {
  "simple average": (prices, memory) => formulas.simpleAverage(prices, 7, memory),
  "exponential average": (prices, memory) => formulas.exponentialAverage(prices, 7, memory),
  "Bollinger band": (prices, memory) => formulas.bollingerBand(prices, 7, 2, memory),
  VWAP: formulas.volumeWeightedAverage,
  volume: formulas.tradedVolume,
  RSI: (prices, memory) => formulas.relativeStrength(prices, 7, memory),
  "MACD line": (prices, memory) => formulas.macdLine(prices, 4, 9, memory),
  "MACD signal": (prices, memory) => formulas.macdSignal(prices, 4, 9, 5, memory),
  "MACD histogram": (prices, memory) => formulas.macdHistogram(prices, 4, 9, 5, memory),
  "%K": (prices, memory) => formulas.stochasticK(prices, 7, 3, memory),
  "%D": (prices, memory) => formulas.stochasticD(prices, 7, 3, 3, memory),
  ATR: (prices, memory) => formulas.averageTrueRange(prices, 7, memory),
};

describe.each(Object.entries(FORMULAS))("%s with a memory", (_, formula) => {
  const read = (count: number, onRead = () => {}) => {
    const random = noise(5);
    return Array.from({ length: count }, (_unused, i): IndicatorPrice => {
      const { time, open, high, low, close, volume } = randomCandle(random, i * WIDTH);
      return {
        time, open, high, low, volume: volume!,
        get value() {
          onRead();
          return close;
        },
      };
    });
  };

  // Shorter than any period, one of each length around them, and long.
  it.each([1, 2, 6, 7, 8, 9, 10, 11, 12, 13, 14, 200])("gives the same values, to the last digit, for %d prices", (count) => {
    const prices = read(count);
    const memory: IndicatorMemory = {};
    formula(prices, memory);
    memory.same = count - 1;
    const random = noise(9);
    for (let i = 0; i < 5; i++) {
      const { open, high, low, close, volume } = randomCandle(random, 0);
      prices[count - 1] = { time: (count - 1) * WIDTH, open, high, low, value: close, volume: volume! };
      expect(formula(prices, memory)).toEqual(formula(prices));
    }
  });

  it("reads as many prices for the last value however many there are", () => {
    const readsFor = (count: number) => {
      let reads = 0;
      const prices = read(count, () => reads++);
      const memory: IndicatorMemory = {};
      formula(prices, memory);
      memory.same = count - 1;
      reads = 0;
      formula(prices, memory);
      return reads;
    };
    expect(readsFor(5000)).toBe(readsFor(50));
  });
});

describe("in a chart", () => {
  const START = 1000 * 24 * WIDTH;
  const random = noise(3);
  const make = (count: number, from = START) =>
    Array.from({ length: count }, (_, i) => randomCandle(random, from + i * WIDTH));
  const candles = makeMutable<CandlePoint[]>([]);
  const liveCandle = makeMutable<CandlePoint | null>(null);
  const data = makeMutable([{ time: START, value: 100 }]);
  const value = makeMutable(100);

  async function show(children: ReactNode, visible = 20) {
    const view = await render(
      <LiveChart
        data={data} value={value} mode="candle" candles={candles} liveCandle={liveCandle}
        candleWidth={WIDTH} timeWindow={visible * WIDTH}
      >
        {children}
      </LiveChart>,
    );
    await act(async () => {
      mockEngine.canvasWidth.set(400);
      mockEngine.canvasHeight.set(900);
      mockEngine.displayWindow.set(visible * WIDTH);
      mockEngine.timestamp.set((liveCandle.get() ?? candles.get().at(-1)!).time + WIDTH / 2);
      runMapperPass(3);
    });
    return view;
  }
  const change = (write: () => void) => act(async () => { write(); runMapperPass(3); });
  const shown = () => Object.values(mockReadouts.get()).map(({ points }) => points.map(({ time, value: v, up }) => [time, v, up]));

  /** Everything calculated again from nothing, by the same formulas. */
  function expected() {
    const all = candles.get().map((candle) => ({ ...candle, value: candle.close, volume: candle.volume! }));
    const live = liveCandle.get();
    if (live) {
      if (all.at(-1)?.time === live.time) all.pop();
      all.push({ ...live, value: live.close, volume: live.volume! });
    }
    const row = (formula: IndicatorFormula, byCandle = false) =>
      formula(all).flatMap((v, i) =>
        v === null ? [] : [[all[i].time + WIDTH / 2, v, byCandle ? all[i].value >= all[i].open : v >= 0]]);
    return [
      row((p) => formulas.simpleAverage(p, 7)),
      row((p) => formulas.bollingerBand(p, 20, 2)), row((p) => formulas.simpleAverage(p, 20)), row((p) => formulas.bollingerBand(p, 20, -2)),
      row(formulas.volumeWeightedAverage), row(formulas.tradedVolume, true), row((p) => formulas.relativeStrength(p, 14)),
      row((p) => formulas.macdHistogram(p, 12, 26, 9)), row((p) => formulas.macdLine(p, 12, 26)), row((p) => formulas.macdSignal(p, 12, 26, 9)),
      row((p) => formulas.stochasticK(p, 14, 1)), row((p) => formulas.stochasticD(p, 14, 1, 3)), row((p) => formulas.averageTrueRange(p, 14)),
    ];
  }

  it("shows what a full calculation gives after every kind of change", async () => {
    candles.set(make(60));
    liveCandle.set(randomCandle(random, START + 60 * WIDTH));
    await show(<><MovingAverage period={7} /><BollingerBands /><Vwap /><Volume /><Rsi /><Macd /><Stochastic /><Atr /></>);
    expect(shown()).toEqual(expected());
    const move = () => liveCandle.set(randomCandle(random, liveCandle.get()!.time));
    const push = (candle: CandlePoint) => candles.modify((all) => {
      "worklet";
      (all as CandlePoint[]).push(candle);
      return all;
    });
    const steps: Record<string, () => void> = {
      "a price": move,
      "another price": move,
      "the candle finishes while it is still the forming one": () => push(liveCandle.get()!),
      "a price in between": move,
      "the next candle starts": () => liveCandle.set(randomCandle(random, liveCandle.get()!.time + WIDTH)),
      "a price of the next candle": move,
      "both at once": () => {
        push(liveCandle.get()!);
        liveCandle.set(randomCandle(random, liveCandle.get()!.time + WIDTH));
      },
      "a finished candle is corrected in place": () => candles.modify((all) => {
        "worklet";
        all[30] = { ...all[30], close: 150, high: 151 };
        return all;
      }),
      "a price after the correction": move,
      "an older page arrives": () => {
        const page = make(50, candles.get()[0].time - 50 * WIDTH);
        candles.modify((all) => {
          "worklet";
          return page.concat(all) as typeof all;
        });
      },
      "a price after the page": move,
      "no candle is forming": () => liveCandle.set(null),
      "one forms again": () => liveCandle.set(randomCandle(random, candles.get().at(-1)!.time + WIDTH)),
      "a price of that one": move,
      "another market": () => {
        candles.set(make(40));
        liveCandle.set(randomCandle(random, START + 40 * WIDTH));
      },
      "a price of the other market": move,
    };
    for (const [name, step] of Object.entries(steps)) {
      await change(step);
      expect({ name, shown: shown() }).toEqual({ name, shown: expected() });
    }
  });

  it("takes a few steps per indicator for a price or a new candle, with any number of candles", async () => {
    const work = async (count: number) => {
      let reads = 0;
      mockOnPrice = (price) => {
        const { value: close, volume } = price;
        Object.defineProperties(price, {
          value: { get: () => (reads++, close) }, volume: { get: () => (reads++, volume) },
        });
      };
      candles.set(make(count));
      liveCandle.set(randomCandle(random, START + count * WIDTH));
      const { unmount } = await show(<><MovingAverage /><Vwap /><Volume /><Rsi /><Macd /></>);
      const checks = jest.spyOn(Number, "isFinite");
      const measure = async (write: () => void) => {
        reads = 0;
        checks.mockClear();
        await change(write);
        return { reads, checks: checks.mock.calls.length };
      };
      const price = await measure(() => liveCandle.set(randomCandle(random, START + count * WIDTH)));
      const candle = await measure(() => {
        const next = candles.get().concat(liveCandle.get()!);
        candles.set(next);
        liveCandle.set(randomCandle(random, START + (count + 1) * WIDTH));
      });
      const counts = { price, candle: { checks: candle.checks } };
      checks.mockRestore();
      mockOnPrice = null;
      await unmount();
      return counts;
    };
    const few = await work(100);
    expect(await work(1000)).toEqual(few);
    expect(few.price.reads).toBeGreaterThan(0);
    expect(few.candle.checks).toBeGreaterThan(0);
  });

  it("gives the app's own formula lists that it can keep", async () => {
    candles.set(make(30));
    liveCandle.set(randomCandle(random, START + 30 * WIDTH));
    const seen: IndicatorPrice[][] = [];
    const extra: unknown[] = [];
    const compute = (prices: IndicatorPrice[], second?: unknown) => {
      seen.push(prices);
      extra.push(second);
      return prices.map(({ value: price }) => price);
    };
    await show(<Indicator label="Own" compute={compute} />);
    const last = seen.at(-1)!;
    const before = last.map(({ value: price }) => price);
    await change(() => liveCandle.set(randomCandle(random, START + 30 * WIDTH)));
    expect(seen.at(-1)).not.toBe(last);
    expect(last.map(({ value: price }) => price)).toEqual(before);
    expect(shown()[0].at(-1)![1]).toBe(liveCandle.get()!.close);
    // Not a memory: a formula like `(prices, period = 14)` would take it for its period.
    expect(new Set(extra)).toEqual(new Set([undefined]));
  });

  it("builds no bars for the candles right of the plot", async () => {
    candles.set(make(300));
    liveCandle.set(randomCandle(random, START + 300 * WIDTH));
    await show(<Volume />);
    mockBars.mockClear();
    await change(() => mockEngine.timestamp.set(START + 40 * WIDTH));
    // Finished candles share the function. Volume bars come newest first.
    const bars = (mockBars.mock.calls as [VolumeBar[]][]).map(([all]) => all).filter((all) => all.length > 1 && all[0].x > all.at(-1)!.x);
    expect(bars.length).toBeGreaterThan(0);
    for (const all of bars) expect(all.length).toBeLessThan(23);
  });
});
