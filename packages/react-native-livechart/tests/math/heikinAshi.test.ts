import {
  formingHeikinAshi,
  heikinAshiCandle,
  updateHeikinAshi,
  type HeikinAshiHistory,
} from "../../src/math/heikinAshi";
import type { CandlePoint } from "../../src/types";

const noise = (seed: number) => () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
const random = noise(11);
const WIDTH = 60;
function randomCandle(time: number): CandlePoint {
  const open = 100 + random() * 10;
  const close = 100 + random() * 10;
  return {
    time, open, close, volume: random() * 5,
    high: Math.max(open, close) + random(), low: Math.min(open, close) - random(),
  };
}
const make = (count: number, from = 0) => Array.from({ length: count }, (_, i) => randomCandle(from + i * WIDTH));
const empty = (): HeikinAshiHistory => ({ lists: { all: [], times: [], formingAt: 0 }, drawn: [] });

/** By the book: each from the one before, from the first candle on. */
function byHand(candles: CandlePoint[]): CandlePoint[] {
  const drawn: CandlePoint[] = [];
  for (const { open, high, low, close, ...rest } of candles) {
    const before = drawn.at(-1);
    const from = before ? (before.open + before.close) / 2 : (open + close) / 2;
    const to = (open + high + low + close) / 4;
    drawn.push({ ...rest, open: from, close: to, high: Math.max(high, from, to), low: Math.min(low, from, to) });
  }
  return drawn;
}
function expectSame(drawn: CandlePoint[], expected: CandlePoint[]) {
  expect(drawn.map(({ time, volume }) => [time, volume])).toEqual(expected.map(({ time, volume }) => [time, volume]));
  for (const key of ["open", "high", "low", "close"] as const) {
    const off = drawn.map((candle, i) => Math.abs(candle[key] - expected[i][key]));
    expect(Math.max(0, ...off)).toBeLessThan(1e-9);
  }
}

it("starts again after a candle without prices", () => {
  const candles = make(6);
  candles[2] = { time: candles[2].time, open: NaN, high: NaN, low: NaN, close: NaN };
  const drawn = updateHeikinAshi(empty(), candles);
  expectSame(drawn.slice(0, 2), byHand(candles.slice(0, 2)));
  expectSame(drawn.slice(3), byHand(candles.slice(3)));
});

it("makes a candle from its own prices and the body before it", () => {
  const first = heikinAshiCandle({ time: 0, open: 10, high: 14, low: 8, close: 12, volume: 3 }, undefined);
  expect(first).toEqual({ time: 0, open: 11, high: 14, low: 8, close: 11, volume: 3 });
  // Its open is outside the real candle, and the wick reaches it.
  expect(heikinAshiCandle({ time: 1, open: 20, high: 24, low: 18, close: 22 }, first))
    .toEqual({ time: 1, open: 11, high: 24, low: 11, close: 21 });
});

it("puts the forming candle after the one before it, also while that has just finished", () => {
  const candles = make(5);
  const drawn = byHand(candles);
  const next = randomCandle(5 * WIDTH);
  expect(formingHeikinAshi(next, drawn)).toEqual(byHand([...candles, next])[5]);
  expect(formingHeikinAshi(candles[4], drawn)).toEqual(drawn[4]);
  expect(formingHeikinAshi(next, [])).toEqual(byHand([next])[0]);
  expect(formingHeikinAshi(null, drawn)).toBeNull();
});

it("gives what a calculation from the first candle gives, after any changes", () => {
  const history = empty();
  let candles = make(80, 1e6);
  // With what was dropped in front, as the opens still follow from it.
  let everything = candles;
  let kinds = 0;
  let isPending = false;
  for (let step = 0; step < 1500; step++) {
    const kind = Math.floor(random() * 6);
    kinds |= 1 << kind;
    if (kind === 0) candles.push(randomCandle(candles.at(-1)!.time + WIDTH));
    if (kind === 1) {
      const at = Math.floor(random() * candles.length);
      candles[at] = randomCandle(candles[at].time);
    }
    if (kind === 2 && candles.length === everything.length) {
      const count = 1 + Math.floor(random() * 90);
      candles = make(count, candles[0].time - count * WIDTH).concat(candles);
    }
    if (kind === 3) candles = candles.slice();
    // A correction that is dropped before it was seen can't be followed.
    if (kind === 4 && !isPending && candles.length > 100) candles = candles.slice(1 + Math.floor(random() * 3));
    if (kind === 5 && step % 20 === 0) candles = make(80, 1e6 + step);
    const front = everything.findIndex(({ time }) => time === candles[0].time);
    const isCorrectedInFront = front > 0 && everything[front].close !== candles[0].close;
    everything = front > 0 && !isCorrectedInFront ? everything.slice(0, front).concat(candles) : candles.slice();
    // Several changes can come at once.
    isPending = everything.length === candles.length && random() < 0.5;
    if (isPending) continue;
    expectSame(updateHeikinAshi(history, candles), byHand(everything).slice(-candles.length));
  }
  expect(kinds).toBe(63);
});

describe("does only what a change needs, with 5,000 candles", () => {
  const candles = make(5000, 1e6);
  const setup = () => {
    const history = empty();
    return { history, before: updateHeikinAshi(history, candles) };
  };
  const newOnes = (after: CandlePoint[], before: CandlePoint[]) => {
    const known = new Set(before);
    return after.filter((candle) => !known.has(candle)).length;
  };

  it("nothing when the same candles arrive in another list", () => {
    const { history, before } = setup();
    expect(updateHeikinAshi(history, candles.map((candle) => ({ ...candle })))).toBe(before);
  });

  it("one candle for a new one, and none for one that is dropped", () => {
    const { history, before } = setup();
    const more = [...candles, randomCandle(1e6 + 5000 * WIDTH)];
    const after = updateHeikinAshi(history, more);
    expect(after).not.toBe(before);
    expect(newOnes(after, before)).toBe(1);
    expect(newOnes(updateHeikinAshi(history, more.slice(3)), after)).toBe(0);
  });

  it("an older page and the few candles after it that it can be seen in", () => {
    const { history, before } = setup();
    const page = make(500, 1e6 - 500 * WIDTH);
    const changed = newOnes(updateHeikinAshi(history, page.concat(candles)), before);
    expect(changed).toBeGreaterThan(510);
    expect(changed).toBeLessThan(550);
  });
});
