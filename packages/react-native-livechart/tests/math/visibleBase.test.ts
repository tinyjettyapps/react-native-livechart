import { makeMultiSeriesEngineScratch } from "../../src/core/useLiveChartSeriesEngine";
import { tickLiveChartSeriesEngineFrame, type MultiEngineTickInput } from "../../src/core/liveChartSeriesEngineTick";
import { moveBase, toAxisUnits } from "../../src/math/priceScale";
import { basePriceAt, rebaseVisible } from "../../src/math/visibleBase";
import type { CandlePoint, SeriesConfig } from "../../src/types";

const line = (values: number[], step = 10): SeriesConfig => ({
  id: "a", data: values.map((value, i) => ({ time: i * step, value })), value: values[values.length - 1],
});
const candle = (time: number, open: number): CandlePoint => ({ time, open, high: open + 5, low: open - 5, close: open + 1 });

describe("basePriceAt", () => {
  it("is the price of the line at that time", () => {
    const series = line([100, 200, 150]);
    expect([0, 5, 10, 12, 20].map((time) => basePriceAt(series, time))).toEqual([100, 150, 200, 190, 150]);
  });

  it("is the first or last price of a series that starts later or has ended", () => {
    expect(basePriceAt(line([100, 200]), -50)).toBe(100);
    expect(basePriceAt(line([100, 200]), 50)).toBe(200);
  });

  it("moves from one open to the next, the forming candle's included", () => {
    const series: SeriesConfig = {
      id: "c", data: [], value: 0, candleWidth: 10, candles: [candle(0, 100), candle(10, 120)], liveCandle: candle(20, 140),
    };
    expect([-5, 0, 5, 10, 15, 20, 30].map((time) => basePriceAt(series, time))).toEqual([100, 100, 110, 120, 130, 140, 140]);
    expect(basePriceAt({ ...series, liveCandle: null }, 15)).toBe(120);
    expect(basePriceAt({ ...series, candles: [] }, 15)).toBe(140);
  });

  it("skips prices that can't be a reference", () => {
    // Between 0 and 50 the reference would be almost nothing, and the gain endless.
    expect(basePriceAt(line([0, 0, 50, 60]), 5)).toBe(50);
    expect(basePriceAt(line([0, 0, 50, 60]), 10.1)).toBe(50);
    expect(basePriceAt(line([-10, 10]), 5)).toBe(10);
    expect(basePriceAt(line([40, NaN]), 15)).toBe(40);
    expect(basePriceAt(line([-10, -20]), 5)).toBe(-15);
    expect(basePriceAt(line([0, 0]), 5)).toBeNaN();
    expect(basePriceAt(line([]), 5)).toBeNaN();
  });
});

it("moves a value to another reference and leaves it alone without one", () => {
  for (const mode of ["percentage", "indexedTo100"] as const) {
    for (const [from, to] of [[80, 160], [-50, 200]]) {
      expect(moveBase(toAxisUnits(120, from, mode), from, to, mode)).toBeCloseTo(toAxisUnits(120, to, mode));
    }
  }
  expect(moveBase(5, 100, 0, "percentage")).toBe(5);
  expect(moveBase(5, NaN, 100, "percentage")).toBe(5);
});

describe("rebaseVisible", () => {
  const series = line(Array.from({ length: 1000 }, (_, i) => 100 + i), 1);
  const revision = {};

  it("converts what is on screen, a short lead-in, and the oldest sample", () => {
    const { series: drawn, base } = rebaseVisible(series, 500, 600, "percentage", revision, undefined);
    expect(base).toBe(600);
    expect(drawn.base).toBe(600);
    expect(drawn.data[0]).toEqual({ time: 0, value: toAxisUnits(100, 600, "percentage") });
    expect([drawn.data[1].time, drawn.data[drawn.data.length - 1].time]).toEqual([480, 600]);
    expect(drawn.data.find(({ time }) => time === 500)!.value).toBe(0);
    expect(series.data[500].value).toBe(600);
  });

  it("hands on the same arrays until the prices, the base or the window change", () => {
    const candles: SeriesConfig = {
      id: "c", value: 1, data: [{ time: 0, value: 1 }], candles: [candle(0, 10)], liveCandle: candle(60, 11),
    };
    for (const item of [series, candles]) {
      const first = rebaseVisible(item, 0, Infinity, "percentage", revision, undefined);
      const again = rebaseVisible({ ...item, value: 7 }, 0, Infinity, "percentage", revision, first);
      expect(again.series.data).toBe(first.series.data);
      expect(again.series.candles).toBe(first.series.candles);
      expect(again.series.liveCandle).toBe(first.series.liveCandle);
      // A price edited without a notification still shows.
      expect(again.series.value).not.toBe(first.series.value);
      for (const other of [
        rebaseVisible(item, 0, Infinity, "percentage", {}, first),
        rebaseVisible(item, 0, Infinity, "percentage", undefined, first),
        rebaseVisible({ ...item, data: item.data.slice() }, 0, Infinity, "percentage", revision, first),
        rebaseVisible(item, 30.5, Infinity, "percentage", revision, first),
      ]) expect(other.series.data).not.toBe(first.series.data);
    }
  });

  it("keeps the forming candle's close", () => {
    const { series: drawn } = rebaseVisible(
      { id: "c", value: 1, data: [{ time: 0, value: 10 }, { time: 60, value: 12 }], candles: [candle(0, 10)], liveCandle: candle(60, 11) },
      0, Infinity, "percentage", revision, undefined,
    );
    expect(drawn.data.map(({ value }) => value)).toEqual([0, 20]);
  });
});

describe("a frame", () => {
  const TIME = 100_000;
  /** Mountains, so that the edge passes highs and lows. */
  const hills = (id: string, start: number, height: number, period: number): SeriesConfig => {
    const data = Array.from({ length: 2400 }, (_, i) => ({
      time: TIME - 2399 + i, value: start * (1 + height * Math.sin(i / period)),
    }));
    return { id, data, value: data[2399].value };
  };
  function run(source: SeriesConfig[], options: Partial<MultiEngineTickInput> = {}) {
    const { state, input } = makeMultiSeriesEngineScratch();
    Object.assign(input, {
      canvasWidth: 400, canvasHeight: 300, timeWindow: 240, smoothing: 0.08, dt: 1000 / 60,
      series: source, revision: {}, visibleBase: "percentage", nowOverride: TIME, ...options,
    });
    const frame = (change: Partial<MultiEngineTickInput> = {}) => {
      Object.assign(input, change);
      tickLiveChartSeriesEngineFrame(state, input);
      input.snap = false;
      return state;
    };
    frame({ snap: true });
    return { state, frame };
  }

  it.each([undefined, { animateExpansion: true }])("keeps the lines in the plot at any scroll speed (%o)", (rangeAnimation) => {
    for (const speed of [0.5, 5, 40]) {
      const { frame } = run([hills("a", 97_000, 0.3, 90), hills("b", 180, 0.6, 55)], { rangeAnimation });
      for (let viewEnd = TIME; viewEnd > TIME - 2000; viewEnd -= speed) {
        const { displayMin, displayMax, rebased, timestamp } = frame({ viewEnd });
        for (const { series } of rebased!.series) {
          for (const { time, value } of series.data) {
            if (time < viewEnd - 240 || time > timestamp) continue;
            if (value < displayMin || value > displayMax) throw new Error(`${value} is outside ${displayMin} to ${displayMax}`);
          }
        }
      }
    }
  });

  it.each([{}, { minRange: 30 }, { referenceValue: 1 }, { indicatorPrices: [{ seriesId: "b", prices: [150, 250] }] }])("moves the range with its lines instead of easing after them (%o)", (options) => {
    // At the live edge the clock steps by half a pixel, here 0.3 s of 240.
    // Short waves: a step is worth several pixels, and the margins change with it.
    const source = [hills("a", 97_000, 0.01, 1.3), hills("b", 180, 0.02, 0.9)];
    const { frame } = run(source, { nowOverride: undefined, nowSeconds: TIME, ...options });
    let steps = 0;
    let changes = 0;
    let before = { ...frame() };
    for (let i = 1; i <= 600; i++) {
      const after = { ...frame({ nowSeconds: TIME + i / 60 }) };
      if (after.timestamp !== before.timestamp) steps++;
      if (after.displayMin !== before.displayMin || after.displayMax !== before.displayMax) changes++;
      before = after;
    }
    expect(steps).toBeGreaterThan(25);
    expect(changes).toBeGreaterThan(0);
    expect(changes).toBeLessThanOrEqual(steps + 2);
  });

  it("fits the prices of indicators in the units of their series", () => {
    const source = [hills("a", 100, 0.01, 90), hills("b", 1000, 0.01, 55)];
    const { state } = run(source, { indicatorPrices: [{ seriesId: "b", prices: [500, 1500] }, { seriesId: "none", prices: [1e6] }] });
    expect(state.displayMin).toBeLessThan(-45);
    expect(state.displayMax).toBeGreaterThan(45);
    expect(state.displayMax).toBeLessThan(80);
  });

  it("holds the tips on their lines while the edge moves", () => {
    const source = [hills("a", 97_000, 0.3, 90)];
    const { frame } = run(source);
    for (let i = 1; i <= 100; i++) {
      const { displayValues, rebased } = frame({ nowOverride: TIME + i });
      expect(displayValues[0]).toBeCloseTo(rebased!.series[0].series.value);
    }
  });

  it("eases a tip whose prices were replaced from where it was", () => {
    const { frame } = run([hills("a", 97_000, 0.3, 90)]);
    const before = frame().displayValues[0];
    const [after] = frame({ nowOverride: TIME + 1, series: [hills("a", 1, 0.3, 90)], revision: {} }).displayValues;
    expect(Math.abs(after - before)).toBeLessThan(5);
  });

  it("makes room for the start of the lines", () => {
    // The only price on screen is far from where the line enters.
    const rising = { id: "a", value: 200, data: [{ time: TIME - 300, value: 100 }, { time: TIME, value: 200 }] };
    expect(run([rising]).state.displayMin).toBeLessThan(0);
    expect(run([rising], { visibleBase: "indexedTo100" }).state.displayMin).toBeLessThan(100);
  });

  it("measures a series that starts on screen from its start, and hides a later gain", () => {
    const late = { id: "b", value: 500, data: [{ time: TIME - 50, value: 100 }, { time: TIME, value: 500 }] };
    const { frame } = run([hills("a", 100, 0.01, 90), late]);
    expect(frame().displayValues[1]).toBe(400);
    const past = run([hills("a", 100, 0.01, 90), late], { viewEnd: TIME - 100 }).state;
    expect(past.displayValues[1]).toBe(0);
    expect(past.displayMax).toBeLessThan(10);
  });

  it("leaves hidden series out of the range, and ready to be shown", () => {
    const hidden = { ...hills("b", 180, 0.9, 55), visible: false };
    const { state } = run([hills("a", 100, 0.01, 90), hidden]);
    expect(state.displayMax).toBeLessThan(10);
    expect(state.rebased!.series[1].base).toBeCloseTo(basePriceAt(hidden, TIME - 240));
  });
});
