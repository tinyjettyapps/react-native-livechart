import { act, render } from "@testing-library/react-native";
import React from "react";
import { makeMutable } from "react-native-reanimated";

import { LiveChartSeries } from "../src/components/LiveChartSeries";
import { hasMultiSeriesChartData } from "../src/core/chartDataPresence";
import {
  tickLiveChartSeriesEngineFrame,
  type MultiEngineTickInput,
  type MultiEngineTickMutable,
} from "../src/core/liveChartSeriesEngineTick";
import type { MultiEngineState } from "../src/core/useLiveChartEngine";
import { interpolateSeriesAtTime } from "../src/hooks/crosshairSeries";
import { rebaseSeries } from "../src/hooks/useRebasedSeries";
import { seriesPresentationSignature } from "../src/hooks/useSeriesPresentation";
import { projectPoint } from "../src/math/markers";
import { seriesCandleAt, withCandleCloses } from "../src/math/seriesCandles";
import type { CandlePoint, SeriesConfig } from "../src/types";
import { installMapperRegistry, runMapperPass } from "./support/mapperRuns";

let mockEngine: MultiEngineState;
jest.mock("../src/components/YAxisOverlay", () => ({
  YAxisOverlay: (props: { engine: typeof mockEngine }) => {
    mockEngine = props.engine;
    return null;
  },
}));
const mockGeometry = jest.fn();
jest.mock("../src/draw/candle", () => {
  const actual = jest.requireActual("../src/draw/candle");
  return {
    ...actual,
    buildCandleGeometry: (...args: Parameters<typeof actual.buildCandleGeometry>) => {
      mockGeometry(args[0], args[1]);
      return actual.buildCandleGeometry(...args);
    },
  };
});
const mockCandleBatch = jest.fn();
jest.mock("../src/components/CandlePathBatch", () => ({
  CandlePathBatch: (props: unknown) => {
    mockCandleBatch(props);
    return null;
  },
}));
const mockStroke = jest.fn();
jest.mock("../src/components/MultiSeriesStroke", () => ({
  MultiSeriesStroke: (props: unknown) => {
    mockStroke(props);
    return null;
  },
}));
installMapperRegistry();

const bar = (time: number, open: number, high: number, low: number, close: number): CandlePoint => ({
  time, open, high, low, close,
});
const finished = [bar(940, 100, 130, 90, 110), bar(950, 110, 115, 95, 105), bar(960, 105, 112, 100, 108)];
const forming = bar(990, 108, 125, 80, 120);
const btc: SeriesConfig = {
  id: "btc", data: [], value: 120, candles: finished, liveCandle: forming, candleWidth: 10,
};
const line: SeriesConfig = {
  id: "avg", data: [{ time: 940, value: 104 }, { time: 990, value: 106 }], value: 106,
};

function fitted(series: SeriesConfig[], input: Partial<MultiEngineTickInput> = {}) {
  const state: MultiEngineTickMutable = {
    displayMin: 0, displayMax: 1, displayWindow: 100, timestamp: 1000, liveEdge: 0,
    displayValues: [], opacities: [],
    extremaMinValue: NaN, extremaMaxValue: NaN, extremaMinTime: NaN, extremaMaxTime: NaN,
  };
  tickLiveChartSeriesEngineFrame(state, {
    dt: 16, canvasWidth: 400, canvasHeight: 300, timeWindow: 100, smoothing: 1, snap: true,
    exaggerate: true, referenceValue: undefined, nowOverride: 1000,
    series: withCandleCloses(series), ...input,
  });
  return state;
}

describe("withCandleCloses", () => {
  it("reads candles as closes and leaves lines alone", () => {
    const [candles, untouched] = withCandleCloses([btc, line]);
    expect(candles.data).toEqual([
      { time: 940, value: 110 }, { time: 950, value: 105 }, { time: 960, value: 108 }, { time: 990, value: 120 },
    ]);
    expect(untouched).toBe(line);
    expect(btc.data).toEqual([]);
  });

  it("returns the same array when no series has candles", () => {
    const series = [line];
    expect(withCandleCloses(series)).toBe(series);
  });

  it("counts a forming candle that is also the last finished one once", () => {
    const [{ data }] = withCandleCloses([{ ...btc, liveCandle: { ...finished[2], close: 111 } }]);
    expect(data.map(({ value }) => value)).toEqual([110, 105, 111]);
  });
});

it("knows a chart has data from its candles alone", () => {
  expect(hasMultiSeriesChartData([btc])).toBe(true);
  expect(hasMultiSeriesChartData([{ ...btc, candles: [] }])).toBe(true);
  expect(hasMultiSeriesChartData([{ ...btc, candles: [], liveCandle: null }])).toBe(false);
});

describe("price range", () => {
  it("fits highs and lows, the forming candle's included", () => {
    const state = fitted([line, btc]);
    // 1% breathing room around 80–130.
    expect(state.displayMin).toBeCloseTo(79.5);
    expect(state.displayMax).toBeCloseTo(130.5);
    expect([state.extremaMinValue, state.extremaMinTime]).toEqual([80, 995]);
    expect([state.extremaMaxValue, state.extremaMaxTime]).toEqual([130, 945]);
  });

  it("ignores candles outside the window and hidden series", () => {
    expect(fitted([btc], { timeWindow: 45 }).extremaMaxValue).toBe(125);
    expect(fitted([line, { ...btc, visible: false }]).extremaMaxValue).toBe(106);
  });

  it("ignores candles after a scrolled-back edge", () => {
    const state = fitted([btc], { viewEnd: 965 });
    expect(state.extremaMinValue).toBe(90);
    expect(state.displayValues).toEqual([108]);
  });

  it("does not read ahead of a replay's presentation time", () => {
    expect(fitted([btc], { presentationTime: 955 }).extremaMinValue).toBe(90);
  });
});

describe("scrubbing", () => {
  const series = withCandleCloses([btc, line]);
  const read = (time: number, maxTime?: number) =>
    interpolateSeriesAtTime(series, time, maxTime, [119, 106]).seriesValues;

  it("reports the close and the whole candle, not a value in between", () => {
    const [candle, average] = read(958);
    expect(candle).toEqual({ id: "btc", label: undefined, value: 105, candle: finished[1] });
    expect(average).not.toHaveProperty("candle");
  });

  it("holds the last close between candles, without a candle", () => {
    expect(read(980)[0]).toEqual({ id: "btc", label: undefined, value: 108 });
  });

  it("reads the forming candle and stops at the live time", () => {
    expect(read(995)[0]).toMatchObject({ value: 120, candle: forming });
    expect(read(995, 957)[0].value).toBe(105);
  });

  it("has nothing before the first candle", () => {
    expect(read(900).map(({ id }) => id)).toEqual(["avg"]);
    expect(seriesCandleAt(btc, 900)).toBeNull();
  });
});

it("pins a marker to the close of the candle it falls in", () => {
  const { y } = projectPoint(955, undefined, "btc", {
    canvasWidth: 400, canvasHeight: 300, padTop: 0, padBottom: 0, padLeft: 0, padRight: 0,
    now: 1000, timestamp: 1000, displayWindow: 100, displayMin: 95, displayMax: 115,
    series: [btc],
  } as unknown as Parameters<typeof projectPoint>[3]);
  expect(y).toBeCloseTo(150);
});

it("measures candles in percent of the first open, or of `base`", () => {
  const [first] = rebaseSeries([btc], "percentage");
  expect(first.candles![0]).toMatchObject({ time: 940, open: 0, high: 30, low: -10, close: 10 });
  expect(first.liveCandle).toMatchObject({ high: 25, low: -20, close: 20 });
  expect(first.value).toBeCloseTo(20);
  expect(rebaseSeries([{ ...btc, base: 200, liveCandle: null }], "percentage")[0]).toMatchObject({
    value: -40, liveCandle: null,
  });
  expect(rebaseSeries([line], "percentage")[0].candles).toBeUndefined();
});

it("re-renders for a new candle color but not for a new price", () => {
  const signature = (change: Partial<SeriesConfig>) => seriesPresentationSignature([{ ...btc, ...change }]);
  expect(signature({ value: 121, liveCandle: { ...forming, close: 121 } })).toBe(signature({}));
  expect(signature({ upColor: "blue" })).not.toBe(signature({}));
  expect(signature({ candles: undefined })).not.toBe(signature({}));
});

describe("LiveChartSeries", () => {
  type Batch = { paths: { upBodiesPath: { get: () => unknown } }; palette: Record<string, string> };
  const batch = () => mockCandleBatch.mock.lastCall[0] as Batch;

  async function show(series: SeriesConfig[]) {
    mockCandleBatch.mockClear();
    mockStroke.mockClear();
    const shared = makeMutable(series);
    const view = await render(<LiveChartSeries series={shared} nowOverride={1000} timeWindow={100} palette={{ wickUp: "#123456" }} />);
    await act(async () => {
      mockEngine.canvasWidth.set(400);
      mockEngine.canvasHeight.set(300);
      mockEngine.displayMin.set(70);
      mockEngine.displayMax.set(140);
      mockEngine.series.set(series);
      runMapperPass(1);
    });
    return { shared, view };
  }

  it("draws candle series as candles and the rest as lines", async () => {
    await show([btc, line]);
    expect(mockCandleBatch).toHaveBeenCalled();
    expect(new Set(mockStroke.mock.calls.map(([{ index }]) => index))).toEqual(new Set([1]));
    expect(batch().palette.wickUp).toBe("#123456");
  });

  it("paints a series' own colors on bodies and wicks", async () => {
    await show([{ ...btc, upColor: "blue", downColor: "purple" }]);
    expect(batch().palette).toEqual({ candleUp: "blue", wickUp: "blue", candleDown: "purple", wickDown: "purple" });
  });

  it("rebuilds only the forming candle on a price", async () => {
    await show([btc]);
    expect(mockGeometry).toHaveBeenCalledWith(finished, null);
    mockGeometry.mockClear();
    await act(async () => {
      mockEngine.series.set([{ ...btc, value: 118, liveCandle: { ...forming, close: 118 } }]);
      runMapperPass(1);
    });
    const [finishedBuilds, formingBuilds] = [false, true].map((isForming) =>
      mockGeometry.mock.calls.filter(([, live]) => (live !== null) === isForming));
    expect(formingBuilds.at(-1)?.[1]).toMatchObject({ close: 118 });
    expect(finishedBuilds).toHaveLength(0);
  });

  it("switches a series between line and candles", async () => {
    const { shared } = await show([line]);
    expect(mockCandleBatch).not.toHaveBeenCalled();
    await act(async () => {
      shared.set([btc]);
      runMapperPass(1);
    });
    expect(mockCandleBatch).toHaveBeenCalled();
  });
});
