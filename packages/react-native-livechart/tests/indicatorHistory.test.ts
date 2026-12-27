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

const noise = (seed: number) => () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
/** 96 a day, so that VWAP starts again between checkpoints. */
const WIDTH = 900;
const START = 1000 * 86_400;

const steps = { count: 0, isOn: false };
/** Counts the prices a formula goes through. */
const counted = (formula: IndicatorFormula): IndicatorFormula => (prices, memory) =>
  !steps.isOn ? formula(prices, memory) : formula(
    new Proxy(prices, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) steps.count++;
        return Reflect.get(target, key, receiver);
      },
    }),
    memory,
  );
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

/** What a chart keeps for one indicator, and what it would calculate from nothing. */
function track(formula: IndicatorFormula, candleWidth: number | null, colorBy: "value" | "candle" = "value") {
  const lists: PriceLists = { all: [], times: [], formingAt: 0 };
  let last: IndicatorPrices | undefined;
  const calculation = { compute: formula, isBuiltIn: true };
  const cache: IndicatorCache = { memory: {}, values: [], points: [] };
  return {
    cache,
    update(samples: CandlePoint[] | LiveChartPoint[], forming: CandlePoint | null, isHistorySame = false) {
      const change = updatePrices(lists, samples, forming, candleWidth, null, isHistorySame);
      if (!change) return change;
      last = {
        all: lists.all, times: lists.times, version: {}, before: last?.version ?? null, ...change, candleWidth, series: null,
      };
      steps.count = 0;
      updateIndicator(cache, last, calculation, colorBy);
      return { ...change, steps: steps.count };
    },
    full(samples: CandlePoint[] | LiveChartPoint[], forming: CandlePoint | null) {
      const fresh: PriceLists = { all: [], times: [], formingAt: 0 };
      const change = updatePrices(fresh, samples, forming, candleWidth, null) ?? { added: 0, dropped: 0, same: 0 };
      const { all, times } = fresh;
      const other: IndicatorCache = { memory: {}, values: [], points: [] };
      updateIndicator(other, { all, times, version: {}, before: null, ...change, candleWidth, series: null }, calculation, colorBy);
      return { lists: { all, times }, values: other.values, points: other.points };
    },
    lists,
  };
}

const candleAt = (random: () => number, time: number): CandlePoint => {
  const open = 100 + random() * 10;
  const close = 100 + random() * 10;
  return {
    time, open, close, volume: random() * 5,
    high: Math.max(open, close) + random(), low: Math.min(open, close) - random(),
  };
};

/** The largest difference between two lists of numbers, and whether they have the same gaps. */
function compare(a: (number | null)[], b: (number | null)[]) {
  let difference = a.length === b.length ? 0 : Infinity;
  a.forEach((x, i) => {
    const y = b[i];
    if (x === null || y === null || x === undefined) difference = x === y ? difference : Infinity;
    else difference = Math.max(difference, Math.abs(x - y));
  });
  return difference;
}

type State = { candles: CandlePoint[]; forming: CandlePoint | null };
/** Each keeps the history sorted, as other objects now and then. */
const CHANGES: Record<string, (state: State, random: () => number) => State> = {
  price: ({ candles, forming }, random) => ({
    candles, forming: candleAt(random, forming?.time ?? candles.at(-1)!.time + WIDTH),
  }),
  candle: ({ candles, forming }, random) => {
    const done = forming && forming.time > candles.at(-1)!.time ? forming : candleAt(random, candles.at(-1)!.time + WIDTH);
    return { candles: [...candles, done], forming: candleAt(random, done.time + WIDTH) };
  },
  "finished while forming": ({ candles, forming }) =>
    forming && forming.time > candles.at(-1)!.time ? { candles: [...candles, { ...forming }], forming } : { candles, forming },
  "not forming": ({ candles }) => ({ candles, forming: null }),
  correction: ({ candles, forming }, random) => {
    const at = Math.floor(random() * candles.length);
    return { candles: candles.map((c, i) => (i === at ? candleAt(random, c.time) : c)), forming };
  },
  copies: ({ candles, forming }) => ({ candles: candles.map((c) => ({ ...c })), forming: forming && { ...forming } }),
  page: ({ candles, forming }, random) => {
    const count = 1 + Math.floor(random() * 400);
    const page = Array.from({ length: count }, (_, i) => candleAt(random, candles[0].time - (count - i) * WIDTH));
    return { candles: [...page, ...candles], forming };
  },
  "shorter history": ({ candles, forming }, random) => ({
    candles: candles.slice(Math.min(candles.length - 1, Math.floor(random() * 300))), forming,
  }),
  "moving window": ({ candles, forming }, random) => ({
    candles: [...candles.slice(3), candleAt(random, candles.at(-1)!.time + WIDTH)], forming: forming && candleAt(random, candles.at(-1)!.time + 2 * WIDTH),
  }),
  "page and correction": ({ candles, forming }, random) => {
    const page = Array.from({ length: 200 }, (_, i) => candleAt(random, candles[0].time - (200 - i) * WIDTH));
    const at = Math.floor(random() * candles.length);
    return { candles: [...page, ...candles.map((c, i) => (i === at ? candleAt(random, c.time) : c))], forming };
  },
};
const MOVES_FRONT = ["page", "shorter history", "moving window", "page and correction"];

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
