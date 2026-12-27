import {
  closedUntil,
  makeChartHistory,
  nextOpen,
  normalizeClosedHours,
  toChartCandle,
  toChartMarkers,
  toChartSpan,
  toChartTime,
  toRealCandle,
  toRealGap,
  toRealMarker,
  toRealTime,
  updateChartHistory,
  type ClosedHours,
} from "../../src/math/closedHours";
import type { CandlePoint, LiveChartPoint, Marker } from "../../src/types";

function randomFrom(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

const closedHours = (...spans: [number, number][]): ClosedHours =>
  normalizeClosedHours(spans.map(([from, to]) => ({ from, to })))!;

const HOUR = 3600;
const DAY = 24 * HOUR;
// Monday 2023-11-13 00:00 UTC. Sessions run 14:30–21:00, Monday to Friday.
const MONDAY = 1699833600;
const open = (day: number) => MONDAY + day * DAY + 14.5 * HOUR;
const close = (day: number) => MONDAY + day * DAY + 21 * HOUR;
const nights = closedHours(
  [close(0), open(1)],
  [close(1), open(2)],
  [close(2), open(3)],
  [close(3), open(4)],
  [close(4), open(7)],
  [close(7), open(8)],
);

describe("normalizeClosedHours", () => {
  it("drops unusable spans, sorts, merges, and sums the closed time", () => {
    expect(
      closedHours(
        [300, 400],
        [100, 150],
        [NaN, 20],
        [50, Infinity],
        [90, 90],
        [80, 70],
        [140, 200],
        [200, 210],
      ),
    ).toEqual({ from: [100, 300], to: [210, 400], seam: [100, 190] });
  });

  it("is null when nothing is closed", () => {
    expect(normalizeClosedHours(undefined)).toBeNull();
    expect(normalizeClosedHours([])).toBeNull();
    expect(normalizeClosedHours([{ from: 2, to: 1 }])).toBeNull();
  });

  it("leaves the app's array alone", () => {
    const spans = [{ from: 3, to: 4 }, { from: 1, to: 2 }];
    normalizeClosedHours(spans);
    expect(spans[0].from).toBe(3);
  });
});

describe("time conversion", () => {
  const closed = closedHours([100, 200], [300, 350]);

  it("takes the closed seconds before a time off it", () => {
    expect([50, 100, 150, 200, 250, 300, 340, 350, 400].map((t) => toChartTime(closed, t)))
      .toEqual([50, 100, 100, 100, 150, 200, 200, 200, 250]);
  });

  it("reads a seam as the next open", () => {
    expect([50, 99, 100, 101, 200, 250].map((t) => toRealTime(closed, t)))
      .toEqual([50, 99, 200, 201, 350, 400]);
  });

  it("leaves times alone without closed hours", () => {
    expect(toChartTime(null, 7)).toBe(7);
    expect(toRealTime(null, 7)).toBe(7);
    expect(closedUntil(null, 7)).toBeNull();
  });

  it("round-trips every open time, keeps order, and agrees with a plain sum", () => {
    const random = randomFrom(42);
    const wrong: unknown[] = [];
    for (let round = 0; round < 200; round++) {
      const spans = Array.from({ length: 1 + Math.floor(random() * 12) }, () => {
        const from = MONDAY + Math.floor(random() * 5000);
        return { from, to: from + Math.floor(random() * 600) - 20 };
      });
      const timeline = normalizeClosedHours(spans);
      let openSeconds = MONDAY - 100;
      for (let t = MONDAY - 100; t < MONDAY + 6000; t++) {
        const isClosed = spans.some((s) => t >= s.from && t < s.to);
        const chart = toChartTime(timeline, t);
        const real = toRealTime(timeline, chart);
        if (
          chart !== openSeconds ||
          (closedUntil(timeline, t) !== null) !== isClosed ||
          (!isClosed && real !== t) ||
          // Chart → real → chart holds for every chart time, seams included.
          toChartTime(timeline, real) !== chart
        )
          wrong.push({ round, t, chart, real });
        if (!isClosed) openSeconds++;
      }
    }
    expect(wrong).toEqual([]);
  });

  it("finds the end of the closed span, and the next open", () => {
    expect([99, 100, 199, 200].map((t) => closedUntil(closed, t))).toEqual([null, 200, 200, null]);
    expect([0, 150, 200, 349, 350].map((t) => nextOpen(closed, t))).toEqual([200, 200, 350, 350, null]);
  });
});

describe("chart histories", () => {
  const closed = closedHours([100, 200]);
  const at = (time: number, close = 1): CandlePoint => ({ time, open: 1, high: 2, low: 0, close });

  it("keeps the closing print and drops points inside the closed span", () => {
    const points = [90, 100, 101, 199, 200, 210].map((time) => ({ time, value: time }));
    const { open: converted } = updateChartHistory(makeChartHistory<LiveChartPoint>(), points, closed, false);
    expect(converted).toEqual([
      { time: 90, value: 90 },
      { time: 100, value: 100 },
      { time: 100, value: 200 },
      { time: 110, value: 210 },
    ]);
  });

  it("drops a candle that starts at the close, and keeps its other fields", () => {
    const candles = [{ ...at(90), volume: 5 }, at(100), at(150), at(200)];
    const { open: converted } = updateChartHistory(makeChartHistory<CandlePoint>(), candles, closed, true);
    expect(converted).toEqual([{ ...at(90), volume: 5 }, at(100)]);
    expect(candles[3].time).toBe(200);
    expect(toChartCandle(closed, at(150))).toBeNull();
    expect(toChartCandle(closed, null)).toBeNull();
    expect(toChartCandle(closed, at(260))).toEqual(at(160));
    expect(toRealCandle(closed, at(160))).toEqual(at(260));
    expect(toRealCandle(closed, null)).toBeNull();
  });

  it.each([false, true])(
    "stays equal to a full conversion under any in-place edit (candles: %s)",
    (candle) => {
      type Item = LiveChartPoint & CandlePoint;
      const random = randomFrom(candle ? 7 : 99);
      const pick = (n: number) => Math.floor(random() * n);
      const item = (time: number) =>
        (candle
          ? { time, open: random(), high: random(), low: random(), close: random(), volume: random() }
          : { time, value: random() }) as unknown as Item;
      const fields = candle ? ["open", "high", "low", "close", "volume"] : ["value"];
      const spans = closedHours([1050, 1100], [1200, 1290], [1400, 1500]);
      const source: Item[] = [];
      const history = makeChartHistory<Item>();
      let next = 1000;
      for (let step = 0; step < 3000; step++) {
        const edit = pick(8);
        const i = pick(source.length);
        if (edit <= 2 || source.length === 0) source.push(item((next += pick(4))));
        else if (edit === 3) source.splice(0, pick(4));
        else if (edit === 4) (source[i] as unknown as Record<string, number>)[fields[pick(fields.length)]] = random();
        else if (edit === 5) source.splice(i, 1);
        else if (edit === 6) source[source.length - 1] = item(source[source.length - 1].time);
        else source.unshift(item(source[0].time - pick(3)));
        if (next > 1700) {
          source.length = 0;
          next = 1000;
        }
        const incremental = updateChartHistory(history, source, spans, candle).open;
        const full = updateChartHistory(makeChartHistory<Item>(), source, spans, candle).open;
        expect(incremental).toEqual(full);
      }
    },
  );

  it("converts only the new tail, also after a trim from the front", () => {
    const source = Array.from({ length: 100 }, (_, i) => ({ time: i * 3, value: i }));
    const history = makeChartHistory<LiveChartPoint>();
    const before = updateChartHistory(history, source, closed, false).open.slice();
    source.push({ time: 300, value: 100 });
    source.splice(0, 10);
    const after = updateChartHistory(history, source, closed, false).open;
    expect(after).toHaveLength(before.length - 9);
    after.slice(0, -1).forEach((point, i) => expect(point).toBe(before[i + 10]));
  });
});

describe("annotations", () => {
  const closed = closedHours([100, 200]);

  it("gives a marker its own time back, even from a seam", () => {
    const marker: Marker = { id: "a", kind: "trade", time: 150, data: 1 };
    const [converted] = toChartMarkers(closed, [marker]);
    expect(converted.time).toBe(100);
    expect(toRealMarker(converted)).toEqual(marker);
  });

  it("converts ranges, and drops one that is closed throughout", () => {
    expect(toChartSpan(closed, { from: 50, to: 250, label: "x" })).toEqual({ from: 50, to: 150, label: "x" });
    expect(toChartSpan(closed, { from: 100, to: 180 })).toBeNull();
    expect(toChartSpan(closed, { from: 150 })).toEqual({ from: 100, to: undefined });
    expect(toChartSpan(closed, { to: 150 })).toEqual({ from: undefined, to: 100 });
  });

  it("finds the app's own gap again", () => {
    const gaps = [
      { from: 10, to: 20, kind: "no-trades" as const },
      { from: 90, to: 150, kind: "unavailable" as const },
    ];
    expect(toRealGap(closed, gaps, { from: 90, to: 100, kind: "unavailable" })).toBe(gaps[1]);
    const unknown = { from: 1, to: 2, kind: "unknown" as const };
    expect(toRealGap(closed, gaps, unknown)).toBe(unknown);
  });
});
