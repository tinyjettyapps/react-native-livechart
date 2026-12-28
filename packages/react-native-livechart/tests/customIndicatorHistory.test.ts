import { atr, customValues, ema, rsi, sma, type CustomFormula } from "../src/math/customIndicator";
import type { IndicatorFormula } from "../src/math/indicators";
import type { CandlePoint, IndicatorPrice, IndicatorValue, LiveChartPoint } from "../src/types";
import {
  candleAt, CHANGES, compare, counted, MOVES_FRONT, noise, START, steps, track, WIDTH, type State,
} from "./support/priceHistory";

const calls = { count: 0 };
type Formula = Pick<CustomFormula<object>, "value"> & Partial<CustomFormula<object>>;
const formulaOf = ({ value, lookback = Infinity, inputs = {} }: Formula): IndicatorFormula =>
  counted((prices, memory = {}) =>
    customValues(prices, {
      value: (...args) => {
        calls.count++;
        return value(...args);
      },
      params: {}, lookback, inputs,
    }, memory));

const highest = (period: number) => (prices: IndicatorPrice[], i: number) => {
  let high = prices[i].high;
  for (let j = Math.max(0, i - period + 1); j < i; j++) high = Math.max(high, prices[j].high);
  return high;
};
const difference = (a: IndicatorValue, b: IndicatorValue) => (a === null || b === null ? null : a - b);

const FORMULAS: Record<string, Formula> = {
  "highest of 10": { value: highest(10), lookback: 9 },
  // Further back than two checkpoints of a built-in formula are apart.
  "highest of 201": { value: highest(201), lookback: 200 },
  "highest of 201, lookback unsaid": { value: highest(201) },
  "against the first price": { value: (prices, i) => prices[i].value / prices[0].value },
  "with gaps": {
    value: (prices, i) => (i < 5 || prices[i].value > 107 ? null : prices[i].value - prices[i - 5].value), lookback: 5,
  },
  "one input against another": {
    value: (_, i, __, { fast, slow }) => difference(fast[i], slow[i]), lookback: 0, inputs: { fast: ema(5), slow: ema(12) },
  },
  "every input, looked back on": {
    value: (prices, i, _, inputs) => {
      const now = [inputs.mean[i], inputs.strength[i], inputs.range[i - 7]];
      if (i < 7 || now.includes(null)) return null;
      return now[0]! + now[1]! * now[2]! - inputs.mean[i - 3]! + prices[i - 7].value;
    },
    lookback: 7,
    inputs: { mean: sma(4), strength: rsi(7), range: atr(6) },
  },
  "inputs, lookback unsaid": { value: (_, i, __, { fast }) => difference(fast[i], fast[0]), inputs: { fast: sma(1) } },
};

/** The first of a run of random changes after which the values are not those of a full calculation. */
function firstMistake(formula: Formula, seed: number) {
  const random = noise(seed * 77);
  let state: State = {
    candles: Array.from({ length: 700 }, (_, i) => candleAt(random, START + i * WIDTH)), forming: null,
  };
  const kept = track(formulaOf(formula), WIDTH);
  kept.update(state.candles, state.forming);
  // Inputs keep running sums, whose last digits depend on where they began.
  const tolerance = Object.keys(formula.inputs ?? {}).length > 0 ? 1e-6 : 0;
  for (let i = 0; i < 60; i++) {
    const names = Object.keys(CHANGES).filter((change) => i >= 20 || !MOVES_FRONT.includes(change));
    const change = names[Math.floor(random() * names.length)];
    const next = CHANGES[change](state, random);
    kept.update(next.candles, next.forming, next.candles === state.candles);
    state = next;
    const { values, points } = kept.full(state.candles, state.forming);
    const { cache } = kept;
    const isRight =
      compare(cache.values, values) <= tolerance &&
      cache.points.map(({ time }) => time).join() === points.map(({ time }) => time).join() &&
      compare(cache.points.map(({ value }) => value), points.map(({ value }) => value)) <= tolerance;
    if (!isRight) return { seed, i, change };
  }
  return null;
}
const mistakes = (formula: Formula) =>
  [1, 2, 3].map((seed) => firstMistake(formula, seed)).filter((mistake) => mistake !== null);

describe.each(Object.entries(FORMULAS))("%s", (_, formula) => {
  it("shows what a full calculation gives, whatever changes", () => {
    expect(mistakes(formula)).toEqual([]);
  });
});

it("notices a formula that reads further back than it says", () => {
  const found = mistakes({ value: highest(10), lookback: 0 });
  expect(found.length).toBeGreaterThan(0);
  // Only when the front moves: a value never reads a price that comes after it.
  for (const { change } of found) expect(MOVES_FRONT).toContain(change);
});

describe("work", () => {
  const work = (formula: Formula, count: number) => {
    const random = noise(4);
    const candles = Array.from({ length: count }, (_, i) => candleAt(random, START - (count - i) * WIDTH));
    const forming = candleAt(random, START + WIDTH);
    const kept = track(formulaOf(formula), WIDTH);
    kept.update(candles, candleAt(random, START));
    const measure = (samples: CandlePoint[], last: CandlePoint, isHistorySame = false) => {
      calls.count = 0;
      // Looked at once for each point that is made.
      const drawn = jest.spyOn(Number, "isFinite");
      const change = kept.update(samples, last, isHistorySame)!;
      const points = drawn.mock.calls.length;
      drawn.mockRestore();
      return { calls: calls.count, reads: change.steps, points };
    };
    steps.isOn = true;
    const price = measure(candles, candleAt(random, START), true);
    const longer = [...candles, candleAt(random, START)];
    const candle = measure(longer, forming);
    const page = Array.from({ length: 100 }, (_, i) => candleAt(random, candles[0].time - (100 - i) * WIDTH));
    const older = measure([...page, ...longer], forming);
    const oldestGone = measure([...page.slice(1), ...longer], forming);
    steps.isOn = false;
    return { price, candle, older, oldestGone };
  };

  it.each(["highest of 10", "highest of 201", "one input against another", "every input, looked back on"])(
    "of %s is the same with any number of prices",
    (name) => {
      const few = work(FORMULAS[name], 1000);
      const many = work(FORMULAS[name], 5000);
      expect(many).toEqual(few);
      expect(few.price.calls).toBe(1);
      // The one that is finished, and the next.
      expect(few.candle.calls).toBe(2);
    },
  );

  it("goes over an older page and as far after it as a value looks back", () => {
    const { older, oldestGone } = work(FORMULAS["highest of 201"], 1000);
    expect([older.calls, oldestGone.calls]).toEqual([300, 200]);
  });

  it("is one value per price without a lookback too, until the oldest price is another one", () => {
    const few = work(FORMULAS["against the first price"], 500);
    const many = work(FORMULAS["against the first price"], 5000);
    expect(many.price).toEqual(few.price);
    expect([few.price.calls, many.price.calls, many.oldestGone.calls]).toEqual([1, 1, 5101]);
  });
});

it("keeps up with a line whose oldest point leaves with each new one", () => {
  const range = (from: number): LiveChartPoint[] =>
    Array.from({ length: 600 }, (_, i) => ({ time: START + from + i, value: Math.sin(from + i) }));
  for (const formula of Object.values(FORMULAS)) {
    const kept = track(formulaOf(formula), null);
    for (let i = 0; i <= 300; i++) kept.update(range(i), null);
    expect(compare(kept.cache.values, kept.full(range(300), null).values)).toBeLessThan(1e-7);
  }
});
