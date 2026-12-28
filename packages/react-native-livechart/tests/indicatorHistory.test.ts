import * as formulas from "../src/math/indicators";
import {
  updateIndicator,
  updatePrices,
  type IndicatorCache,
  type IndicatorFormula,
  type IndicatorPrices,
  type PriceLists,
} from "../src/math/indicators";
import type { CandlePoint, LiveChartPoint } from "../src/types";
import {
  candleAt, CHANGES, compare, counted, MOVES_FRONT, noise, START, steps, track, WIDTH, type State,
} from "./support/priceHistory";

const FORMULAS: Record<string, IndicatorFormula> = {
  "simple average": counted((p, m) => formulas.simpleAverage(p, 7, m)),
  "exponential average": counted((p, m) => formulas.exponentialAverage(p, 7, m)),
  "Bollinger band": counted((p, m) => formulas.bollingerBand(p, 7, 2, m)),
  VWAP: counted(formulas.volumeWeightedAverage),
  volume: counted(formulas.tradedVolume),
  RSI: counted((p, m) => formulas.relativeStrength(p, 7, m)),
  "MACD line": counted((p, m) => formulas.macdLine(p, 4, 9, m)),
  "MACD signal": counted((p, m) => formulas.macdSignal(p, 4, 9, 5, m)),
  "MACD histogram": counted((p, m) => formulas.macdHistogram(p, 4, 9, 5, m)),
  "%K": counted((p, m) => formulas.stochasticK(p, 7, 3, m)),
  "%D": counted((p, m) => formulas.stochasticD(p, 7, 3, 3, m)),
  ATR: counted((p, m) => formulas.averageTrueRange(p, 7, m)),
};

describe.each(Object.entries(FORMULAS))("%s over a long history", (name, formula) => {
  it("shows what a full calculation gives, whatever changes", () => {
    const colorBy = name === "volume" ? "candle" : "value";
    for (let seed = 1; seed <= 4; seed++) {
      const random = noise(seed * 77);
      let state: State = {
        candles: Array.from({ length: 700 }, (_, i) => candleAt(random, START + i * WIDTH)),
        forming: null,
      };
      const kept = track(formula, WIDTH, colorBy);
      kept.update(state.candles, state.forming);
      // Exact until the first price has been another one.
      let isExact = true;
      for (let i = 0; i < 60; i++) {
        const names = Object.keys(CHANGES).filter((change) => i >= 20 || !MOVES_FRONT.includes(change));
        const change = names[Math.floor(random() * names.length)];
        const next = CHANGES[change](state, random);
        kept.update(next.candles, next.forming, next.candles === state.candles);
        state = next;
        isExact &&= !MOVES_FRONT.includes(change);
        const full = kept.full(state.candles, state.forming);
        const { values, points } = kept.cache;
        const at = { seed, i, change };
        expect({ at, times: kept.lists.times.join() }).toEqual({ at, times: full.lists.times.join() });
        expect({ at, points: points.map(({ time }) => time).join() }).toEqual({ at, points: full.points.map(({ time }) => time).join() });
        const worst = Math.max(
          compare(values, full.values),
          compare(points.map((p) => p.value), full.points.map((p) => p.value)),
        );
        expect({ at, isRight: worst <= (isExact ? 0 : 1e-7) }).toEqual({ at, isRight: true });
        expect({ at, up: points.filter((p, j) => p.up !== full.points[j].up && Math.abs(p.value) > 1e-7).length }).toEqual({ at, up: 0 });
      }
    }
  });

  it("costs the same for a price, a new candle and a page, however long the history is", () => {
    steps.isOn = true;
    const work = (count: number) => {
      const random = noise(4);
      const candles = Array.from({ length: count }, (_, i) => candleAt(random, START - (count - i) * WIDTH));
      const kept = track(formula, WIDTH);
      const all = kept.update(candles, candleAt(random, START))!.steps;
      const price = kept.update(candles, candleAt(random, START), true)!.steps;
      const candle = kept.update([...candles, candleAt(random, START)], candleAt(random, START + WIDTH))!.steps;
      const first = candles[0].time;
      const page = Array.from({ length: 100 }, (_, i) => candleAt(random, first - (100 - i) * WIDTH));
      const older = kept.update([...page, ...candles, candleAt(noise(1), START)], candleAt(random, START + WIDTH))!.steps;
      const shorter = kept.update([...candles.slice(100), candleAt(noise(1), START)], candleAt(random, START + WIDTH))!.steps;
      return { all, price, candle, older, shorter };
    };
    const few = work(1600);
    const many = work(6400);
    steps.isOn = false;
    expect(many.all).toBeGreaterThan(few.all * 3);
    expect(many.price).toBe(few.price);
    expect(many.candle).toBe(few.candle);
    expect(few.price).toBeLessThan(60);
    // The page, and what follows until the numbers are the ones already known.
    expect(many.older).toBeLessThan(few.all / 2);
    expect(many.shorter).toBeLessThan(few.all / 2);
  });

  it("fills in what was too early to tell once there are older prices, even with flat ones", () => {
    const flat = (from: number, to: number) => Array.from({ length: to - from }, (_, i): CandlePoint => (
      { time: START + (from + i) * WIDTH, open: 5, high: 5, low: 5, close: 5, volume: 1 }));
    const kept = track(formula, WIDTH);
    kept.update(flat(0, 400), null);
    kept.update(flat(-200, 400), null);
    expect(kept.cache.values).toEqual(kept.full(flat(-200, 400), null).values);
    kept.update(flat(50, 400), null);
    expect(kept.cache.values).toEqual(kept.full(flat(50, 400), null).values);
  });
});

describe("prices of a line", () => {
  const point = (i: number): LiveChartPoint => ({ time: START + i, value: Math.sin(i) });
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => point(from + i));

  it("says what is new, gone and the same", () => {
    const kept = track(FORMULAS.RSI, null);
    kept.update(range(0, 500), null);
    expect(kept.update(range(0, 500), null)).toBeNull();
    expect(kept.update(range(0, 501), null)).toMatchObject({ added: 0, dropped: 0, same: 500 });
    expect(kept.update(range(1, 502), null)).toMatchObject({ added: 0, dropped: 1, same: 500 });
    expect(kept.update(range(-50, 502), null)).toMatchObject({ added: 51, dropped: 0, same: 552 });
    expect(kept.update(range(900, 950), null)).toMatchObject({ added: 0, dropped: 0, same: 0 });
    expect(kept.update([], null)).toMatchObject({ same: 0 });
    expect(kept.cache.points).toEqual([]);
    expect(kept.update([], null)).toBeNull();
  });

  it("does not add up differences while the oldest point leaves with each new one", () => {
    for (const formula of Object.values(FORMULAS)) {
      const kept = track(formula, null);
      kept.update(range(0, 600), null);
      for (let i = 1; i <= 400; i++) kept.update(range(i, 600 + i), null);
      expect(compare(kept.cache.values, kept.full(range(400, 1000), null).values)).toBeLessThan(1e-7);
    }
  });
});

it("calculates everything again after missing a version of the prices", () => {
  const random = noise(8);
  const candles = Array.from({ length: 300 }, (_, i) => candleAt(random, START + i * WIDTH));
  const lists: PriceLists = { all: [], times: [], formingAt: 0 };
  const cache: IndicatorCache = { memory: {}, values: [], points: [] };
  let version: object | null = null;
  const next = (samples: CandlePoint[]): IndicatorPrices => {
    const change = updatePrices(lists, samples, null, WIDTH, null)!;
    const before = version;
    version = {};
    return { ...lists, version, before, ...change, candleWidth: WIDTH, series: null };
  };
  const calculation = { compute: FORMULAS.RSI, isBuiltIn: true };
  updateIndicator(cache, next(candles), calculation, "value");
  const corrected = candles.map((c, i) => (i === 40 ? { ...c, close: 200, high: 200 } : c));
  next(corrected);
  const appended = [...corrected, candleAt(random, START + 300 * WIDTH)];
  updateIndicator(cache, next(appended), calculation, "value");
  expect(cache.values).toEqual(track(FORMULAS.RSI, WIDTH).full(appended, null).values);
});
