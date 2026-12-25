import { makeMutable } from "react-native-reanimated";

import { buildCandleGapGeometry } from "../src/draw/candleGap";
import { buildCandleGeometry } from "../src/draw/candle";
import { buildLinePoints, type ChartPadding } from "../src/draw/line";
import { buildLineGapGeometry } from "../src/draw/lineGap";
import { computeScrubDotY, computeValueAtY, pinnedPlotY } from "../src/hooks/crosshairShared";
import { priceToY, yToPrice } from "../src/hooks/overlayScale";
import { nextPriceRange } from "../src/hooks/usePanScroll";
import { computeReferenceLineLayout } from "../src/hooks/useReferenceLine";
import { scaledPriceRange } from "../src/hooks/useYAxisScaleGesture";
import { projectMarkers, type ProjectedMarker } from "../src/math/markers";
import { buildReferenceLineSeriesPoints } from "../src/math/referenceLineSeries";
import { sampleThresholdY, thresholdLineY } from "../src/math/threshold";
import {
  tickLiveChartEngineFrame,
  type EngineTickMutable,
} from "../src/core/liveChartEngineTick";
import {
  tickLiveChartSeriesEngineFrame,
  type MultiEngineTickMutable,
} from "../src/core/liveChartSeriesEngineTick";
import { formatAxisPrice } from "../src/hooks/useAxisUnits";
import { rebaseSeries } from "../src/hooks/useRebasedSeries";
import { formatPercent } from "../src/math/priceScale";

const MIN = 10;
const MAX = 1000;
const W = 400;
const H = 300;
const padding: ChartPadding = { top: 20, bottom: 40, left: 10, right: 60 };
const NOW = 1000;
const WINDOW = 100;
const { top, bottom } = padding;

// Halfway up a 10–1000 log axis is 100; on a linear one it is 505.
const MIDDLE = top + (H - top - bottom) / 2;

const flat = (price: number) => [
  { time: 900, value: price },
  { time: 1000, value: price },
];
const candle = (price: number, time = 950) => ({
  time, open: price, high: price, low: price, close: price,
});
const font = {
  getSize: () => 12,
  getMetrics: () => ({ ascent: -9, descent: 3 }),
  measureText: (text: string) => ({ width: text.length * 7 }),
  getGlyphIDs: (text: string) => Array.from(text, () => 1),
  getGlyphWidths: (ids: number[]) => ids.map(() => 7),
} as never;

/** Every way the chart turns a price into a height. */
const projections: Record<string, (price: number, isLog: boolean) => number> = {
  "line history": (price, isLog) =>
    buildLinePoints(flat(price), price, NOW, WINDOW, MIN, MAX, W, H, padding, undefined, true, undefined, undefined, isLog)[1],
  "dense line": (price, isLog) => {
    const dense = Array.from({ length: 2000 }, (_, i) => ({ time: 900 + i / 20, value: price }));
    return buildLinePoints(dense, price, NOW, WINDOW, MIN, MAX, W, H, padding, undefined, false, undefined, undefined, isLog)[101];
  },
  "live tip": (price, isLog) =>
    buildLinePoints(flat(50), price, NOW, WINDOW, MIN, MAX, W, H, padding, undefined, false, undefined, undefined, isLog).at(-1)!,
  "candle wick": (price, isLog) =>
    buildCandleGeometry([candle(price)], null, padding, W, H, 900, WINDOW, MIN, MAX, 5, undefined, isLog).wicks[0].y1,
  "candle body": (price, isLog) =>
    buildCandleGeometry([], candle(price), padding, W, H, 900, WINDOW, MIN, MAX, 5, undefined, isLog).bodies[0].y,
  "candle gap": (price, isLog) =>
    buildCandleGapGeometry(
      [candle(price, 920)], null, [{ from: 940, to: 960, kind: "no-trades" }], padding, W, H, 900, WINDOW, MIN, MAX, 5, true, true, true, undefined, isLog,
    ).marks[0].y,
  "line gap": (price, isLog) =>
    buildLineGapGeometry(
      flat(price), [{ from: 940, to: 960, kind: "no-trades" }], padding, W, H, 900, WINDOW, MIN, MAX, true, true, true, isLog,
    ).bridges[0].y,
  "scrub dot": (price, isLog) => computeScrubDotY(price, MIN, MAX, H, top, bottom, isLog),
  "pinned level": (price, isLog) => pinnedPlotY(price, MIN, MAX, H, top, bottom, isLog),
  threshold: (price, isLog) => thresholdLineY(price, MIN, MAX, H, top, bottom, isLog),
  "threshold series": (price, isLog) =>
    sampleThresholdY(flat(price), NOW, WINDOW, MIN, MAX, H, top, bottom, 8, undefined, isLog)[3],
  "reference series": (price, isLog) =>
    buildReferenceLineSeriesPoints(flat(price), NOW, WINDOW, MIN, MAX, W, H, padding, true, true, undefined, NOW, isLog)[1],
  "reference line": (price, isLog) =>
    computeReferenceLineLayout(
      W, H, padding, { value: price, label: "x" }, String, font, MIN, MAX, 0, 1, undefined, undefined, undefined, 0, font, font, undefined, undefined, undefined, isLog,
    ).y,
  marker: (price, isLog) => {
    const out: ProjectedMarker[] = [];
    projectMarkers([{ id: "a", time: 950, value: price, kind: "trade" }], out, {
      canvasWidth: W, canvasHeight: H, padTop: top, padBottom: bottom, padLeft: 10, padRight: 60,
      timestamp: NOW, displayWindow: WINDOW, displayMin: MIN, displayMax: MAX, isLog,
    });
    return out[0].y;
  },
  "overlay bridge": (price, isLog) =>
    priceToY(price, {
      min: MIN, max: MAX, isLog, window: WINDOW, now: NOW,
      plot: { left: 10, right: 340, top, bottom: H - bottom, width: W, height: H },
    }),
};

describe.each(Object.entries(projections))("%s", (_name, project) => {
  it("puts prices at the axis's height", () => {
    expect(project(100, true)).toBeCloseTo(MIDDLE, 6);
    expect(project(505, false)).toBeCloseTo(MIDDLE, 6);
    expect(project(505, true)).toBeLessThan(MIDDLE - 30);
  });
});

it("reads the same price back from a height", () => {
  expect(computeValueAtY(MIDDLE, MIN, MAX, H, top, bottom, true)).toBeCloseTo(100);
  const plot = { left: 0, right: W, top, bottom: H - bottom, width: W, height: H };
  expect(yToPrice(MIDDLE, { min: MIN, max: MAX, isLog: true, window: 1, now: 0, plot })).toBeCloseTo(100);
});

describe("gestures on a log axis", () => {
  it("pans by ratio, and back to where it started", () => {
    const start = { min: 10, max: 1000 };
    const moved = nextPriceRange(start, 60, 240, NaN, NaN, 1, true);
    expect(moved.max / moved.min).toBeCloseTo(100);
    expect(moved.min).toBeCloseTo(10 * Math.pow(100, 0.25));
    const back = nextPriceRange(moved, -60, 240, NaN, NaN, 1, true);
    expect(back.min).toBeCloseTo(10);
    expect(back.max).toBeCloseTo(1000);
  });

  it("stops at the allowed distance from the fitted range", () => {
    const up = nextPriceRange({ min: 10, max: 1000 }, 5000, 240, 10, 1000, 0.5, true);
    expect(up.max).toBeCloseTo(10_000);
    const down = nextPriceRange({ min: 10, max: 1000 }, -5000, 240, 10, 1000, 0.5, true);
    expect(down.min).toBeCloseTo(1);
  });

  it("zooms out without reaching zero", () => {
    const range = scaledPriceRange({ min: 10, max: 1000 }, 3, true);
    expect(range.min).toBeCloseTo(0.1);
    expect(range.max).toBeCloseTo(100_000);
  });
});

describe("log engines", () => {
  const points = [
    { time: 980, value: 10 },
    { time: 1000, value: 1000 },
  ];
  const common = {
    dt: 16.67, canvasWidth: 320, canvasHeight: 200, timeWindow: 30, smoothing: 0.2,
    exaggerate: false, referenceValue: undefined, nowOverride: 1000, isLog: true,
  };
  function runSingle(extra: object, frames = 300) {
    const state: EngineTickMutable = {
      displayValue: 1000, displayMin: 0, displayMax: 1, displayWindow: 30, timestamp: 1000, liveEdge: 0, edgeValue: 0,
      extremaMinValue: NaN, extremaMaxValue: NaN, extremaMinTime: NaN, extremaMaxTime: NaN,
      fitMin: 0, fitMax: 1, adjustedViewRangeMin: NaN, adjustedViewRangeMax: NaN,
    };
    for (let i = 0; i < frames; i++) {
      tickLiveChartEngineFrame(state, { ...common, targetValue: 1000, points, ...extra });
    }
    return state;
  }
  function runSeries(extra: object, frames = 300) {
    const state: MultiEngineTickMutable = {
      displayMin: 0, displayMax: 1, displayWindow: 30, timestamp: 1000, liveEdge: 0, displayValues: [], opacities: [],
      extremaMinValue: NaN, extremaMaxValue: NaN, extremaMinTime: NaN, extremaMaxTime: NaN,
    };
    for (let i = 0; i < frames; i++) {
      tickLiveChartSeriesEngineFrame(state, { ...common, series: [{ id: "a", value: 1000, data: points }], ...extra });
    }
    return state;
  }

  describe.each([["LiveChart", runSingle], ["LiveChartSeries", runSeries]])("%s", (_name, run) => {
    it("fits the data with equal room at both ends", () => {
      const { displayMin, displayMax } = run({});
      expect(displayMin).toBeGreaterThan(0);
      expect(10 / displayMin).toBeCloseTo(displayMax / 1000);
    });

    it("stays positive on every frame of a range change", () => {
      for (let frames = 1; frames < 40; frames++) {
        expect(run({}, frames).displayMin).toBeGreaterThan(0);
      }
    });

    it("ignores levels a log axis can't show", () => {
      const plain = run({});
      const withZero = run({ referenceValue: 0, referenceValues: [-5, 0] });
      expect(withZero.displayMin).toBe(plain.displayMin);
      expect(run({ referenceValues: [2] }).displayMin).toBeLessThan(2);
    });
  });

  it("draws data that reaches zero on a linear range", () => {
    const state = runSingle({ points: [{ time: 980, value: 0 }, { time: 1000, value: 1000 }] });
    const linear = runSingle({ points: [{ time: 980, value: 0 }, { time: 1000, value: 1000 }], isLog: false });
    expect(state.displayMin).toBe(linear.displayMin);
  });
});

describe("percentages", () => {
  it("labels an axis price, or shows the price without a usable reference", () => {
    const units = (base: number) => ({ mode: "percentage" as const, base: makeMutable(base), format: formatPercent });
    expect(formatAxisPrice(105, String, units(100))).toBe("+5.00%");
    expect(formatAxisPrice(105, String, units(NaN))).toBe("105");
    expect(formatAxisPrice(105, String, undefined)).toBe("105");
  });

  it("measures each series from its own reference and leaves the source alone", () => {
    const series = [
      { id: "btc", value: 110_000, data: [{ time: 1, value: 100_000 }, { time: 2, value: 110_000 }] },
      { id: "sol", value: 180, base: 200, data: [{ time: 1, value: 190 }, { time: 2, value: 180 }] },
      { id: "new", value: 7, data: [] },
    ];
    const before = JSON.stringify(series);
    const rebased = rebaseSeries(series, "percentage");
    expect(rebased.map((item) => item.value)).toEqual([10, -10, 0]);
    expect(rebased[0].data.map((point) => point.value)).toEqual([0, 10]);
    expect(rebased[1].data[0].value).toBeCloseTo(-5);
    expect(rebaseSeries(series, "indexedTo100")[0].value).toBeCloseTo(110);
    expect(JSON.stringify(series)).toBe(before);
  });
});
