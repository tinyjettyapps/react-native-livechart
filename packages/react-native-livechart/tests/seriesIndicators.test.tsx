import { act, render } from "@testing-library/react-native";
import React, { type ReactNode } from "react";
import { makeMutable, type SharedValue } from "react-native-reanimated";

import type { ColoredText } from "../src/components/ColoredTexts";
import { BollingerBands, Indicator, MovingAverage } from "../src/components/Indicator";
import { IndicatorBars, IndicatorPanel, Macd, Rsi, Volume } from "../src/components/IndicatorPanel";
import { createIndicator } from "../src/components/createIndicator";
import { LiveChart } from "../src/components/LiveChart";
import { LiveChartSeries } from "../src/components/LiveChartSeries";
import type { MultiEngineState } from "../src/core/useLiveChartEngine";
import type { ChartPadding } from "../src/draw/line";
import type { VolumeBar } from "../src/draw/volume";
import type { useCrosshairSeries } from "../src/hooks/useCrosshairSeries";
import { ema, sma } from "../src/math/customIndicator";
import { macdLine, relativeStrength } from "../src/math/indicators";
import type { CandlePoint, IndicatorPrice, LiveChartPoint, LiveChartSeriesProps, Marker, SeriesConfig } from "../src/types";
import { installMapperRegistry, mapperCount, mapperRunsDuring, runMapperPass } from "./support/mapperRuns";

let mockEngine: MultiEngineState;
jest.mock("../src/core/useLiveChartSeriesEngine", () => {
  const actual = jest.requireActual("../src/core/useLiveChartSeriesEngine");
  return {
    ...actual,
    useLiveChartSeriesEngine: (...args: unknown[]) => (mockEngine = actual.useLiveChartSeriesEngine(...args)),
  };
});
let mockCrosshair: ReturnType<typeof useCrosshairSeries>;
let mockScrubArgs: unknown[];
jest.mock("../src/hooks/useCrosshairSeries", () => {
  const actual = jest.requireActual("../src/hooks/useCrosshairSeries");
  return {
    ...actual,
    useCrosshairSeries: (...args: unknown[]) => {
      mockScrubArgs = args;
      return (mockCrosshair = actual.useCrosshairSeries(...args));
    },
  };
});
interface Line {
  points: LiveChartPoint[];
  min: number;
  max: number;
  padding: ChartPadding;
  isLog: boolean;
}
const mockLine = jest.fn<void, [Line]>();
jest.mock("../src/math/referenceLineSeries", () => {
  const actual = jest.requireActual("../src/math/referenceLineSeries");
  return {
    ...actual,
    buildReferenceLineSeriesPoints: (...args: unknown[]) => {
      mockLine({ points: args[0], min: args[3], max: args[4], padding: args[7], isLog: args[12] } as Line);
      return actual.buildReferenceLineSeriesPoints(...args);
    },
  };
});
const mockBars = jest.fn<void, [VolumeBar[]]>();
jest.mock("../src/draw/candleBodyPath", () => ({
  buildCandleBodyPath: (builder: { detach(): unknown }, bars: VolumeBar[], isUp: boolean) => {
    if (isUp) mockBars(bars);
    return builder.detach();
  },
}));
let mockTexts: SharedValue<ColoredText[]>[] = [];
jest.mock("../src/components/ColoredTexts", () => ({
  ColoredTexts: ({ texts }: { texts: SharedValue<ColoredText[]> }) => {
    if (!mockTexts.includes(texts)) mockTexts.push(texts);
    return null;
  },
}));
const mockProps: Record<string, Record<string, unknown>> = {};
function mockRecorded(name: string) {
  return (props: Record<string, unknown>) => {
    mockProps[name] = props;
    return null;
  };
}
jest.mock("../src/components/CrosshairLine", () => ({ CrosshairLine: mockRecorded("crosshair") }));
jest.mock("../src/components/LeftEdgeFade", () => ({ LeftEdgeFade: mockRecorded("fade") }));
jest.mock("../src/components/XAxisOverlay", () => ({
  XAxisOverlay: mockRecorded("timeAxis"),
  XAxisGridLines: mockRecorded("timeGrid"),
}));
jest.mock("../src/hooks/usePanScroll", () => {
  const actual = jest.requireActual("../src/hooks/usePanScroll");
  return {
    ...actual,
    usePanScroll: (options: Record<string, unknown>) => {
      mockProps.panScroll = options;
      return actual.usePanScroll(options);
    },
  };
});

jest.mock("../src/hooks/useYAxisScaleGesture", () => {
  const actual = jest.requireActual("../src/hooks/useYAxisScaleGesture");
  return {
    ...actual,
    useYAxisScaleGesture: (options: Record<string, unknown>) => {
      mockProps.priceDrag = options;
      return actual.useYAxisScaleGesture(options);
    },
  };
});
jest.mock("../src/components/MarkerOverlay", () => ({ MarkerOverlay: mockRecorded("markers") }));
jest.mock("../src/components/ReferenceLineOverlay", () => ({ ReferenceLineOverlay: mockRecorded("referenceLine") }));

installMapperRegistry();
const callbacks = new Map<number, (frame: object) => void>();
(globalThis as Record<string, unknown>)._frameCallbackRegistry = {
  registerFrameCallback: (callback: () => void, id: number) => callbacks.set(id, callback),
  unregisterFrameCallback: (id: number) => callbacks.delete(id),
  manageStateFrameCallback: () => {},
};

const INSETS = { left: 20, right: 60, top: 10, bottom: 30 };
const bar = (time: number, open: number, close: number, volume: number): CandlePoint => ({
  time, open, high: Math.max(open, close), low: Math.min(open, close), close, volume,
});
const line = (id: string, values: number[]): SeriesConfig => ({
  id, data: values.map((value, i) => ({ time: 910 + i * 10, value })), value: values[values.length - 1],
});
const btc = () => line("btc", [100, 110, 105, 120]);
const eth = () => line("eth", [10, 12, 11, 14]);
/** Candles twice as wide as the steps of the lines. */
const sol = (): SeriesConfig => ({
  id: "sol", label: "Solana", data: [], value: 115, candleWidth: 20,
  candles: [bar(910, 100, 110, 5), bar(930, 110, 105, 10)], liveCandle: bar(950, 105, 115, 2000),
});

async function show(all: SeriesConfig[], children: ReactNode, props: Partial<LiveChartSeriesProps> = {}) {
  const series = makeMutable(all);
  const chart = (content: ReactNode, extra: Partial<LiveChartSeriesProps>) => (
    <LiveChartSeries
      series={series} timeWindow={100} nowOverride={1000} insets={INSETS} dot={{ pulse: false }} legend={false}
      formatValue={(price) => price.toFixed(1)} {...extra}
    >
      {content}
    </LiveChartSeries>
  );
  const settle = () =>
    act(async () => {
      for (let i = 0; i < 150; i++) {
        for (const frame of callbacks.values()) frame({ timeSincePreviousFrame: 1000 / 60 });
        runMapperPass(1);
      }
    });
  const view = await render(chart(children, props));
  await act(async () => {
    mockEngine.canvasWidth.set(480);
    mockEngine.canvasHeight.set(400);
  });
  await settle();
  return {
    series,
    settle,
    update: async (content: ReactNode, extra = props) => {
      await view.rerender(chart(content, extra));
      await settle();
    },
    unmount: () => view.unmount(),
  };
}
/** 4 px per second from x = 20. */
async function holdAt(time: number) {
  const { handlers } = mockCrosshair.gesture as unknown as {
    handlers: { onStart: (event: { x: number; y: number }) => void };
  };
  await act(async () => {
    handlers.onStart({ x: 20 + (time - 900) * 4, y: 80 });
    runMapperPass(3);
  });
}
const lastLine = () => mockLine.mock.lastCall![0];
const drawn = () => lastLine().points.map(({ time, value }) => [time, value]);
const texts = () => mockTexts.flatMap((all) => all.get());
const words = () => texts().map(({ text }) => text);
const closes = (prices: IndicatorPrice[]) => prices.map(({ value }) => value);
/** `MovingAverage` and `Rsi`'s kind of panel, as an app would write them. */
const Average = createIndicator({
  params: { period: 2 },
  label: ({ period }) => `MA ${period}`,
  lookback: ({ period }) => period - 1,
  value: (prices, i, { period }) => {
    "worklet";
    if (i < period - 1) return null;
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += prices[j].value;
    return sum / period;
  },
});
const Spread = createIndicator({
  label: "Spread",
  lookback: 0,
  inputs: () => ({ fast: ema(1), slow: sma(2) }),
  value: (_, i, __, { fast, slow }) => {
    "worklet";
    const [a, b] = [fast[i], slow[i]];
    return a === null || b === null ? null : a - b;
  },
  panel: true,
});

beforeEach(() => {
  mockTexts = [];
  mockLine.mockClear();
  mockBars.mockClear();
});

describe("which series", () => {
  it("reads the first by default, or the one named", async () => {
    const { update } = await show([btc(), eth()], <MovingAverage period={2} />);
    expect(drawn()).toEqual([[920, 105], [930, 107.5], [940, 112.5]]);
    await update(<MovingAverage period={2} seriesId="eth" />);
    expect(drawn()).toEqual([[920, 11], [930, 11.5], [940, 12.5]]);
  });

  it("reads candles with their own width, through the middle of the bodies", async () => {
    await show([btc(), sol()], <MovingAverage period={1} seriesId="sol" />);
    expect(drawn()).toEqual([[920, 110], [940, 105], [960, 115]]);
  });

  it("applies a panel's to all it contains, unless one names its own", async () => {
    const seen: Record<string, number[]> = {};
    const note = (name: string) => (prices: IndicatorPrice[]) => (seen[name] = closes(prices));
    await show(
      [btc(), eth(), sol()],
      <IndicatorPanel seriesId="eth">
        <Indicator compute={note("inherited")} />
        <IndicatorBars compute={note("bars")} />
        <Indicator compute={note("own")} seriesId="sol" />
      </IndicatorPanel>,
    );
    expect(seen).toEqual({ inherited: [10, 12, 11, 14], bars: [10, 12, 11, 14], own: [110, 105, 115] });
  });

  it("draws nothing for an unknown one", async () => {
    await show([btc()], <><BollingerBands seriesId="nope" /><Rsi seriesId="nope" /><Volume seriesId="nope" /></>);
    expect(drawn()).toEqual([]);
    expect(mockEngine.displayMax.get()).toBeLessThan(130);
    await holdAt(925);
    expect(words()).toEqual(expect.arrayContaining(["RSI 14", "Vol", "–"]));
  });

  it("is ignored in LiveChart", async () => {
    const seen: Record<string, number[]> = {};
    await render(
      <LiveChart data={makeMutable(btc().data)} value={makeMutable(120)}>
        <Indicator compute={(prices) => (seen.price = closes(prices))} seriesId="eth" />
        <IndicatorPanel seriesId="eth">
          <Indicator compute={(prices) => (seen.panel = closes(prices))} />
        </IndicatorPanel>
      </LiveChart>,
    );
    expect(seen).toEqual({ price: [100, 110, 105, 120], panel: [100, 110, 105, 120] });
  });

  it("copes with a chart that has no series yet", async () => {
    const { series, settle } = await show([], <><MovingAverage period={2} /><Rsi /></>);
    expect(drawn()).toEqual([]);
    await act(async () => series.set([btc()]));
    await settle();
    expect(mockLine.mock.calls.some(([{ points }]) => points.at(-1)?.value === 112.5)).toBe(true);
  });
});

it.each([
  ["a line", btc, (item: SeriesConfig) => { item.data[3].value = 200; }],
  ["the forming candle", sol, (item: SeriesConfig) => { item.liveCandle!.close = 200; }],
])("notices an edit in place of %s", async (_, make, edit) => {
  const { series } = await show([make()], <Indicator compute={closes} />);
  await act(async () => {
    series.modify((all) => {
      "worklet";
      edit(all[0]);
      return all;
    });
  });
  expect(drawn().at(-1)![1]).toBe(200);
});

describe("an indicator from createIndicator", () => {
  const SCALES: [string, Partial<LiveChartSeriesProps>][] = [
    ["linear", {}],
    ["percentage", { priceScale: "percentage" }],
    ["percentage from the left edge", { priceScale: { mode: "percentage", base: "visible" } }],
    ["indexed", { priceScale: "indexedTo100" }],
  ];
  it.each(SCALES)("is drawn where a built-in one is on a %s axis, on any series", async (_, props) => {
    for (const id of [undefined, "eth", "sol"]) {
      const { update, unmount } = await show([btc(), eth(), sol()], <MovingAverage period={2} seriesId={id} />, props);
      const builtIn = lastLine().points;
      expect(builtIn.length).toBeGreaterThan(1);
      await update(<Average seriesId={id} />);
      expect(lastLine().points).toEqual(builtIn);
      await unmount();
    }
  });

  it.each(SCALES)("calculates its own panel from real prices on a %s axis", async (_, props) => {
    await show([btc(), eth()], <Spread seriesId="eth" />, props);
    expect(drawn().map(([, value]) => value)).toEqual([1, -0.5, 1.5]);
  });

  it("is named after its series where another has the same", async () => {
    const onScrub = jest.fn();
    await show([btc(), sol()], <><Average seriesId="btc" /><Average seriesId="sol" /><Spread seriesId="sol" /></>, { onScrub });
    await holdAt(945);
    expect(onScrub.mock.lastCall![0].indicators).toEqual([
      { label: "btc MA 2", value: 112.5 }, { label: "Solana MA 2", value: 107.5 }, { label: "Spread", value: -2.5 },
    ]);
  });

  it.each([
    ["on the price", <Average key="a" />, [[920, 105], [930, 107.5], [940, 112.5]]],
    ["in a panel", <Spread key="s" />, [[920, 5], [930, -2.5], [940, 7.5]]],
  ])("does not show a replay what comes later, and goes back with it, %s", async (_, indicator, all) => {
    const presentationTime = makeMutable<number | undefined>(935);
    const { settle } = await show([btc()], indicator, { presentationTime });
    const at = async (time: number) => {
      await act(async () => presentationTime.set(time));
      await settle();
      return drawn();
    };
    expect(drawn()).toEqual(all.slice(0, 2));
    expect(await at(951)).toEqual(all);
    expect(await at(925)).toEqual(all.slice(0, 1));
    expect(await at(951)).toEqual(all);
  });
});

describe("price scales", () => {
  it.each(["percentage", "indexedTo100"] as const)("draws in the %s units of its series", async (priceScale) => {
    const start = priceScale === "percentage" ? 0 : 100;
    const { update } = await show([btc(), { ...eth(), base: 20 }, sol()], <MovingAverage period={1} />, { priceScale });
    // From 100, its first point.
    expect(drawn().map(([, value]) => value)).toEqual([0, 10, 5, 20].map((value) => start + value));
    await update(<MovingAverage period={1} seriesId="eth" />);
    expect(drawn().map(([, value]) => value)).toEqual([-50, -40, -45, -30].map((value) => start + value));
    await update(<MovingAverage period={1} seriesId="sol" />);
    // From the first open, 100.
    expect(drawn().map(([, value]) => Math.round(value))).toEqual([10, 5, 15].map((value) => start + value));
  });

  it("calculates panels from real prices and volumes", async () => {
    const seen: Record<string, (number | null)[]> = {};
    const note = (name: string, compute: (prices: IndicatorPrice[]) => (number | null)[]) =>
      (prices: IndicatorPrice[]) => (seen[name] = compute(prices));
    const panel = (seriesId?: string) => (
      <IndicatorPanel seriesId={seriesId}>
        <Indicator compute={note("rsi", (prices) => relativeStrength(prices, 2))} />
        <Indicator compute={note("macd", (prices) => macdLine(prices, 1, 2))} />
        <Indicator compute={note("volume", (prices) => prices.map(({ volume }) => volume))} />
      </IndicatorPanel>
    );
    const { update } = await show([eth(), sol()], panel());
    const linear = { ...seen };
    expect(linear.macd.at(-1)).toBeCloseTo(1);
    await update(panel(), { priceScale: "percentage" });
    expect(seen).toEqual(linear);
    await update(panel("sol"), { priceScale: "percentage" });
    expect(seen.volume).toEqual([5, 10, 2000]);
  });

  it("follows a logarithmic axis on the price plot only", async () => {
    const { update } = await show([btc()], <MovingAverage period={1} />, { priceScale: "logarithmic" });
    expect(lastLine()).toMatchObject({ isLog: true, min: mockEngine.displayMin.get(), max: mockEngine.displayMax.get() });
    await update(<Rsi period={2} />);
    expect(lastLine().isLog).toBe(false);
  });
});

describe("price range", () => {
  const far = (prices: IndicatorPrice[]) => prices.map(() => 500);

  it("makes room for indicators, and takes it back", async () => {
    const { update } = await show([btc(), eth()], <Indicator compute={far} seriesId="eth" />);
    expect(mockEngine.displayMax.get()).toBeGreaterThan(500);
    await update(<Indicator compute={far} includeInRange={false} />);
    expect(mockEngine.displayMax.get()).toBeLessThan(150);
    await update(<Indicator compute={far} />);
    expect(mockEngine.displayMax.get()).toBeGreaterThan(500);
    await update(<IndicatorPanel><Indicator compute={far} /></IndicatorPanel>);
    expect(mockEngine.displayMax.get()).toBeLessThan(150);
    await update(<Indicator compute={far} />);
    await update(null);
    expect(mockEngine.displayMax.get()).toBeLessThan(150);
  });

  it("keeps zero off a logarithmic axis", async () => {
    await show([btc()], <Indicator compute={(prices) => prices.map(() => 0)} />, { priceScale: "logarithmic" });
    expect(mockEngine.displayMin.get()).toBeGreaterThan(80);
  });

  it("forgets a hidden series' indicators, whose panel stays", async () => {
    const { series, settle } = await show(
      [btc(), eth()],
      // The first series by default, hidden or not.
      <><Indicator compute={far} label="Far" /><Rsi period={2} /></>,
    );
    const { padding } = lastLine();
    await act(async () => { series.set(series.get().map((item) => ({ ...item, visible: item.id === "eth" }))); });
    await settle();
    expect(mockLine.mock.calls.slice(-2).map(([{ points }]) => points)).toEqual([[], []]);
    expect(lastLine().padding).toEqual(padding);
    expect(mockEngine.displayMax.get()).toBeLessThan(20);
    expect(words()).toEqual(expect.arrayContaining(["RSI 2", "–"]));
  });
});

describe("panels", () => {
  it("take their height from the plot, with the time axis below them", async () => {
    const average = <MovingAverage period={1} />;
    const props: Partial<LiveChartSeriesProps> = {
      timeScroll: { gesture: "axisDrag" }, xAxis: { gridLines: true }, insets: { ...INSETS, bottom: 50 },
      scrub: { seriesTooltip: true }, referenceLines: [{ value: 105 }],
      markers: makeMutable<Marker[]>([{ id: "buy", kind: "trade", time: 920, value: 110 }]),
    };
    const { update } = await show([btc()], average, props);
    expect(lastLine().padding).toMatchObject({ top: 10, bottom: 50 });
    expect(mockProps.fade.clip).toBeUndefined();

    await update(<>{average}<Rsi /><Volume height={50} position="top" /></>);
    const plot = { top: 60, bottom: 122 };
    expect(mockLine.mock.calls.some(([{ padding }]) => padding.top === 60 && padding.bottom === 122)).toBe(true);
    expect(mockProps.timeAxis).toMatchObject({ padding: plot, volumeBandHeight: 72 });
    expect(mockProps.timeGrid).toMatchObject({ padding: plot, volumeBandHeight: 72 });
    expect(mockProps.panScroll).toMatchObject({ padding: plot, panelsBelow: 72 });
    expect(mockProps.priceDrag).toMatchObject({ padding: plot });
    expect(mockProps.markers).toMatchObject({ padding: plot });
    expect(mockProps.referenceLine).toMatchObject({ padding: plot });
    // Dragging the time axis takes its own strip only, so panels can be scrubbed.
    expect(mockScrubArgs[12]).toBe(50);
    // The line runs from the top panel to the time axis.
    expect(mockProps.crosshair.padding).toMatchObject({ top: 10, bottom: 50 });
    // Labels in the left gutter survive the fade.
    expect((mockProps.fade.clip as SharedValue<object>).get()).toMatchObject({ y: 60, height: 400 - 60 - 122 });
  });

  it("draws bars as wide as their own series' candles", async () => {
    const { update } = await show([btc(), sol()], <Volume seriesId="sol" height={74} />);
    const bars = () => mockBars.mock.calls.map(([all]) => all).filter((all) => all.length > 1 && all[0].x > all.at(-1)!.x).at(-1)!;
    const [forming] = bars();
    // 20 s at 4 px, under the middle of the candle.
    expect(forming.x + forming.w / 2).toBeCloseTo(20 + 60 * 4);
    expect(forming.w).toBeGreaterThan(30);
    expect(forming.h).toBeCloseTo(50);
    await update(<IndicatorPanel><IndicatorBars compute={closes} /></IndicatorPanel>);
    expect(bars()[0].w).toBeLessThan(40);
  });
});

describe("scrubbing", () => {
  const tooltip = { scrub: { seriesTooltip: { formatSeriesValue: (value: number, id: string) => `${id}:${value}` } } };

  it("lists the price plot's values in the tooltip and a panel's in the panel", async () => {
    await show(
      [btc(), sol()],
      <><MovingAverage period={1} color="orange" /><MovingAverage period={2} seriesId="sol" /><Volume seriesId="sol" /></>,
      tooltip,
    );
    expect(mockCrosshair.tooltipLayout.get().indicatorRows).toBeUndefined();
    expect(words()).toContain("2.00K");
    await holdAt(945);
    const { indicatorRows, perSeries } = mockCrosshair.tooltipLayout.get();
    expect(indicatorRows).toMatchObject([
      { text: "MA 1 btc:120", color: "orange" }, { text: "MA 2 sol:107.5" },
    ]);
    const { x, y, w, h } = perSeries!.timePill!;
    for (const row of indicatorRows!) {
      expect(row.x).toBeGreaterThan(x);
      expect(row.x + row.text.length * 7).toBeLessThan(x + w);
      expect(row.y).toBeLessThan(y + h);
    }
    // The values of the series themselves stay clear of the list.
    for (const pill of perSeries!.pills) expect(pill.y).toBeGreaterThanOrEqual(y + h);
    expect(words()).toEqual(expect.arrayContaining(["MA 1 btc:120", "10.00"]));
    expect(words()).not.toContain("2.00K");
  });

  it("uses the chart's format and leaves unlabelled indicators out", async () => {
    await show([btc()], <><MovingAverage period={1} /><Indicator compute={closes} /></>, { scrub: { seriesTooltip: true } });
    await holdAt(925);
    expect(mockCrosshair.tooltipLayout.get().indicatorRows).toMatchObject([{ text: "MA 1 107.5" }]);
  });

  it("names the series where two have the same indicator", async () => {
    const onScrub = jest.fn();
    const { update } = await show(
      [btc(), sol()],
      <>
        <MovingAverage period={1} />
        <MovingAverage period={1} seriesId="sol" />
        <Rsi period={2} />
        <Rsi period={2} seriesId="sol" />
        <Volume seriesId="sol" />
      </>,
      { onScrub },
    );
    expect(words()).toEqual(expect.arrayContaining(["btc RSI 2", "Solana RSI 2", "Vol"]));
    await holdAt(945);
    const { indicators } = onScrub.mock.lastCall![0];
    // The last of Solana's three candles has the first RSI.
    expect(indicators.map(({ label }: { label: string }) => label)).toEqual(["btc MA 1", "Solana MA 1", "btc RSI 2", "Vol"]);
    expect(indicators[1]).toEqual({ label: "Solana MA 1", value: 105 });

    await update(<><MovingAverage period={1} seriesId="btc" /><MovingAverage period={1} /></>);
    await holdAt(925);
    expect(onScrub.mock.lastCall![0].indicators.map(({ label }: { label: string }) => label)).toEqual(["MA 1", "MA 1"]);

    await update(null);
    await holdAt(915);
    expect(onScrub.mock.lastCall![0]).not.toHaveProperty("indicators");
  });
});

it("does not show a replay what comes later", async () => {
  const presentationTime = makeMutable<number | undefined>(935);
  const compute = jest.fn(closes);
  const { settle } = await show([btc(), sol()], (
    <>
      <Indicator compute={compute} />
      <Volume seriesId="sol" />
    </>
  ), { presentationTime });
  expect(drawn()).toEqual([[910, 100], [920, 110], [930, 105]]);
  expect(words()).toContain("10.00");
  compute.mockClear();
  await act(async () => presentationTime.set(936));
  await settle();
  expect(compute).not.toHaveBeenCalled();
  await act(async () => presentationTime.set(951));
  await settle();
  expect(drawn()).toHaveLength(4);
  expect(words()).toContain("2.00K");
  await act(async () => presentationTime.set(905));
  await settle();
  expect(drawn()).toEqual([]);
});

it("costs nothing without indicators and two updates per line and frame with one", async () => {
  const move = () => mockEngine.timestamp.set(mockEngine.timestamp.get() + 0.01);
  const plain = await show([btc()], null);
  const counts = [mapperCount(), mapperRunsDuring(move)];
  await plain.unmount();
  const first = await show([btc()], <MovingAverage />);
  expect(mapperRunsDuring(move) - counts[1]).toBe(2);
  const withOne = mapperCount() - counts[0];
  await first.unmount();
  // Indicators of the first series share its prices.
  await show([btc()], <><MovingAverage /><Indicator compute={closes} /></>);
  expect(mapperCount() - counts[0] - withOne).toBeLessThan(withOne);
});

describe("a stopped chart", () => {
  const indicators = (seriesId: string) => (
    <>
      <MovingAverage period={2} seriesId={seriesId} />
      <BollingerBands period={2} seriesId={seriesId} />
      <Rsi period={2} seriesId={seriesId} />
      <Macd fast={1} slow={2} signal={2} seriesId={seriesId} />
      <Volume seriesId={seriesId} />
      <Average seriesId={seriesId} />
      <Spread seriesId={seriesId} />
    </>
  );
  /** Everything drawn again, for another height. */
  const picture = async (canvasHeight: number) => {
    mockLine.mockClear();
    await act(async () => mockEngine.canvasHeight.set(canvasHeight));
    const lines = mockLine.mock.calls.map(([{ points, min, max }]) => JSON.stringify({ points, min, max })).sort();
    const { displayMin, displayMax } = mockEngine;
    return { lines, bars: mockBars.mock.lastCall![0], legends: texts(), range: [displayMin.get(), displayMax.get()] };
  };
  const edits: ((all: SeriesConfig[]) => void)[] = [
    // A price, then a new candle.
    ([{ data }, , coin]) => { data.push({ time: 950, value: 130 }); coin.liveCandle!.close = 90; },
    ([{ data }, , coin]) => {
      data.push({ time: 960, value: 90 });
      coin.candles!.push(coin.liveCandle!);
      coin.liveCandle = bar(970, 90, 140, 70);
    },
    // An older page.
    ([{ data }, , coin]) => {
      data.unshift({ time: 890, value: 80 }, { time: 900, value: 95 });
      coin.candles!.unshift(bar(890, 60, 100, 9));
    },
    // A correction.
    ([{ data }, , coin]) => { data[3].value = 150; coin.candles![1].close = 160; },
  ];

  it.each([
    ["a line", "btc", {}],
    ["a line in percent", "btc", { priceScale: "percentage" }],
    ["a line in percent from the left edge", "btc", { priceScale: { mode: "percentage", base: "visible" } }],
    ["candles", "sol", {}],
    ["candles in percent from the left edge", "sol", { priceScale: { mode: "percentage", base: "visible" } }],
  ] as [string, string, Partial<LiveChartSeriesProps>][])("draws nothing, and then what one that never stopped shows: %s", async (_, id, props) => {
    const run = async (stops: boolean) => {
      const gate = makeMutable<boolean>(true);
      const { series, settle, unmount } = await show([btc(), eth(), sol()], indicators(id), { ...props, isFrameLoopActive: gate });
      // Another picture before the edits, or the test would prove nothing.
      const before = await picture(410);
      await act(async () => gate.set(!stops));
      mockLine.mockClear();
      for (const edit of edits) {
        // The same array, which only a forced update tells apart.
        await act(async () => series.modify((list) => {
          "worklet";
          edit(list);
          return list;
        }, true));
        await settle();
      }
      const drawn = mockLine.mock.calls.length;
      await act(async () => gate.set(true));
      await settle();
      const after = await picture(400);
      expect(after.lines).not.toEqual(before.lines);
      await unmount();
      mockTexts = [];
      return { drawn, after };
    };
    const running = await run(false);
    const stopped = await run(true);
    expect(running.drawn).toBeGreaterThan(0);
    expect(stopped.drawn).toBe(0);
    expect(stopped.after).toEqual(running.after);
  });

  it("does not follow a replay either", async () => {
    const gate = makeMutable<boolean>(true);
    const presentationTime = makeMutable<number | undefined>(925);
    const { settle } = await show([btc()], <MovingAverage period={1} />, { presentationTime, isFrameLoopActive: gate });
    await act(async () => gate.set(false));
    await act(async () => presentationTime.set(945));
    await settle();
    expect(drawn()).toEqual([[910, 100], [920, 110]]);
    await act(async () => gate.set(true));
    await settle();
    expect(drawn()).toEqual([[910, 100], [920, 110], [930, 105], [940, 120]]);
  });

  it("takes its first prices, so one that starts off screen has some", async () => {
    const { series, settle } = await show([], <MovingAverage period={1} />, { isFrameLoopActive: makeMutable<boolean>(false) });
    await act(async () => series.set([btc()]));
    await settle();
    expect(drawn()).toHaveLength(4);
  });

  it("reads a price once for all indicators on the price plot, and once per panel", async () => {
    const runs = async (children: ReactNode) => {
      const { series, unmount } = await show([btc()], children, { isFrameLoopActive: makeMutable<boolean>(false) });
      const ran = mapperRunsDuring(() => series.set([line("btc", [100, 110, 105, 120, 130])]));
      await unmount();
      return ran;
    };
    const one = await runs(<Rsi />);
    expect(await runs(<><MovingAverage /><BollingerBands /><Rsi /></>)).toBe(one);
    expect(await runs(<><MovingAverage /><BollingerBands /><Rsi /><Macd /></>)).toBe(one + 1);
  });
});

it("keeps indicators up to date while the chart is paused", async () => {
  const { series, settle } = await show([btc()], <MovingAverage period={1} />, { paused: true });
  await act(async () => series.set([line("btc", [100, 110, 105, 120, 130])]));
  await settle();
  expect(drawn()).toHaveLength(5);
});

it("draws MACD bars and lines of one series", async () => {
  await show([eth(), btc()], <Macd fast={1} slow={2} signal={1} seriesId="btc" />);
  expect(drawn().at(-1)![1]).toBeCloseTo(5);
});
