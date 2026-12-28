import {
  updateIndicator,
  updatePrices,
  type IndicatorCache,
  type IndicatorFormula,
  type IndicatorPrices,
  type PriceLists,
} from "../../src/math/indicators";
import type { CandlePoint, LiveChartPoint } from "../../src/types";

export const noise = (seed: number) => () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
/** 96 a day, so that VWAP starts again between checkpoints. */
export const WIDTH = 900;
export const START = 1000 * 86_400;

export const steps = { count: 0, isOn: false };
/** Counts the prices a formula goes through. */
export const counted = (formula: IndicatorFormula): IndicatorFormula => (prices, memory) =>
  !steps.isOn ? formula(prices, memory) : formula(
    new Proxy(prices, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) steps.count++;
        return Reflect.get(target, key, receiver);
      },
    }),
    memory,
  );
/** What a chart keeps for one indicator, and what it would calculate from nothing. */
export function track(formula: IndicatorFormula, candleWidth: number | null, colorBy: "value" | "candle" = "value") {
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

export const candleAt = (random: () => number, time: number): CandlePoint => {
  const open = 100 + random() * 10;
  const close = 100 + random() * 10;
  return {
    time, open, close, volume: random() * 5,
    high: Math.max(open, close) + random(), low: Math.min(open, close) - random(),
  };
};

/** The largest difference between two lists of numbers, and whether they have the same gaps. */
export function compare(a: (number | null)[], b: (number | null)[]) {
  let difference = a.length === b.length ? 0 : Infinity;
  a.forEach((x, i) => {
    const y = b[i];
    if (x === null || y === null || x === undefined) difference = x === y ? difference : Infinity;
    else difference = Math.max(difference, Math.abs(x - y));
  });
  return difference;
}

export type State = { candles: CandlePoint[]; forming: CandlePoint | null };
/** Each keeps the history sorted, as other objects now and then. */
export const CHANGES: Record<string, (state: State, random: () => number) => State> = {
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
export const MOVES_FRONT = ["page", "shorter history", "moving window", "page and correction"];
