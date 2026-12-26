import { act, render } from "@testing-library/react-native";
import React, { type ReactNode } from "react";
import { makeMutable, type SharedValue } from "react-native-reanimated";

import type { ColoredText } from "../src/components/ColoredTexts";
import { Indicator, MovingAverage } from "../src/components/Indicator";
import { IndicatorBars, IndicatorPanel, Macd, Rsi, Volume } from "../src/components/IndicatorPanel";
import { LiveChart } from "../src/components/LiveChart";
import type { EngineConfig, SingleEngineState } from "../src/core/useLiveChartEngine";
import type { VolumeBar } from "../src/draw/volume";
import type { useCrosshair } from "../src/hooks/useCrosshair";
import {
  formatIndicatorValue,
  indicatorPointAt,
  macdHistogram,
  macdLine,
  macdSignal,
  relativeStrength,
} from "../src/math/indicators";
import type { CandlePoint, IndicatorPrice, LiveChartProps, TooltipRenderProps } from "../src/types";
import { installMapperRegistry, runMapperPass } from "./support/mapperRuns";

let mockEngine: SingleEngineState;
let mockInputs: EngineConfig;
jest.mock("../src/core/useLiveChartEngine", () => {
  const actual = jest.requireActual("../src/core/useLiveChartEngine");
  return {
    ...actual,
    useLiveChartEngine: (config: EngineConfig) => {
      mockInputs = config;
      return (mockEngine = actual.useLiveChartEngine(config));
    },
  };
});
let mockCrosshair: ReturnType<typeof useCrosshair>;
jest.mock("../src/hooks/useCrosshair", () => {
  const actual = jest.requireActual("../src/hooks/useCrosshair");
  return {
    ...actual,
    useCrosshair: (...args: unknown[]) => (mockCrosshair = actual.useCrosshair(...args)),
  };
});
const mockLine = jest.fn();
jest.mock("../src/math/referenceLineSeries", () => {
  const actual = jest.requireActual("../src/math/referenceLineSeries");
  return {
    ...actual,
    buildReferenceLineSeriesPoints: (...args: unknown[]) => {
      const drawn = actual.buildReferenceLineSeriesPoints(...args);
      mockLine({ min: args[3], max: args[4], padding: args[7], isLog: args[12], drawn });
      return drawn;
    },
  };
});
const mockBars = jest.fn();
jest.mock("../src/draw/candleBodyPath", () => ({
  buildCandleBodyPath: (builder: { detach(): unknown }, bars: unknown, isUp: boolean) => {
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
installMapperRegistry();

const priced = (values: number[]): IndicatorPrice[] =>
  values.map((value, time) => ({ time, value, open: value, high: value, low: value, volume: 1 }));
const rounded = (values: (number | null)[]) =>
  values.map((value) => (value === null ? null : Number(value.toFixed(3))));

describe("formulas", () => {
  it("follows Wilder's RSI", () => {
    // Moves +2, -1, +3: averages 1 up and 0.5 down, then 2 up and 0.25 down.
    expect(rounded(relativeStrength(priced([10, 12, 11, 14]), 2))).toEqual([null, null, 66.667, 88.889]);
    expect(relativeStrength(priced([1, 2, 3]), 2)[2]).toBe(100);
    expect(relativeStrength(priced([5, 5, 5]), 2)[2]).toBe(50);
  });

  it("matches a published 14-period RSI", () => {
    // Worked example from StockCharts' RSI page, with its prices rounded to cents.
    const closes = [
      44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28,
      46.28, 46.0, 46.03,
    ];
    const [first, second, third] = relativeStrength(priced(closes), 14).slice(14) as number[];
    expect(Math.abs(first - 70.5)).toBeLessThan(0.1);
    expect(Math.abs(second - 66.3)).toBeLessThan(0.1);
    expect(Math.abs(third - 66.5)).toBeLessThan(0.1);
  });

  it("takes the MACD's signal from its line, once there is one", () => {
    const prices = priced([1, 3, 6]);
    expect(rounded(macdLine(prices, 1, 2))).toEqual([null, 1, 1.333]);
    expect(rounded(macdSignal(prices, 1, 2, 2))).toEqual([null, null, 1.167]);
    expect(rounded(macdHistogram(prices, 1, 2, 2))).toEqual([null, null, 0.167]);
  });

  it("keeps panel values short", () => {
    expect([0, 56.214, -1234, 2_500_000, 3e9, -0.00312].map(formatIndicatorValue)).toEqual([
      "0.00", "56.21", "-1.23K", "2.50M", "3.00B", "-0.0031",
    ]);
  });
});

it("reads the value of the candle at a time, or a point on the line", () => {
  const points = [15, 25, 45].map((time) => ({ time, value: time, up: true }));
  const at = (time: number, width: number | null) => indicatorPointAt(points, time, width)?.value ?? null;
  expect([9, 10, 19, 20, 29, 30, 40, 50].map((time) => at(time, 10))).toEqual([
    null, 15, 15, 25, 25, null, 45, null,
  ]);
  expect([14, 15, 20, 35, 60].map((time) => at(time, null))).toEqual([null, 15, 20, 35, 45]);
});

describe("in a chart", () => {
  const bar = (time: number, open: number, close: number, volume: number): CandlePoint => ({
    time, open, high: Math.max(open, close), low: Math.min(open, close), close, volume,
  });
  const candles = makeMutable([bar(900, 100, 110, 5), bar(910, 110, 105, 10), bar(920, 105, 120, 20)]);
  const liveCandle = makeMutable<CandlePoint | null>(bar(930, 120, 115, 1500));
  const data = makeMutable([{ time: 900, value: 100 }, { time: 935, value: 104 }]);
  const value = makeMutable(115);
  const INSETS = { left: 20, right: 60, top: 10, bottom: 30 };
  const chart = (children: ReactNode, props: Partial<LiveChartProps> = {}) => (
    <LiveChart
      data={data} value={value} mode="candle" candles={candles} liveCandle={liveCandle}
      candleWidth={10} timeWindow={40} nowOverride={940} insets={INSETS}
      formatValue={(price) => price.toFixed(1)} formatTime={(time) => `t${Math.round(time)}`} {...props}
    >
      {children}
    </LiveChart>
  );
  const settle = () =>
    act(async () => {
      mockEngine.canvasWidth.set(480);
      mockEngine.canvasHeight.set(400);
      mockEngine.timestamp.set(940);
      mockEngine.displayWindow.set(40);
      mockEngine.displayMin.set(100);
      mockEngine.displayMax.set(120);
      runMapperPass(3);
    });
  async function show(children: ReactNode, props?: Partial<LiveChartProps>) {
    const view = await render(chart(children, props));
    await settle();
    return {
      ...view,
      update: async (next: ReactNode, nextProps = props) => {
        await view.rerender(chart(next, nextProps));
        await settle();
      },
    };
  }
  /** 10 px per second from x = 20. */
  async function holdAt(time: number) {
    const { handlers } = mockCrosshair.gesture as unknown as {
      handlers: { onStart: (event: { x: number; y: number }) => void };
    };
    await act(async () => {
      handlers.onStart({ x: 20 + (time - 900) * 10, y: 80 });
      runMapperPass(3);
    });
  }
  const texts = () => mockTexts.flatMap((all) => all.get());
  const words = () => texts().map(({ text }) => text);
  const closes = (prices: IndicatorPrice[]) => prices.map(({ value: close }) => close);
  /** The panel's bars, oldest first. Candle bodies share the function, but come oldest first. */
  const bars = (): VolumeBar[] =>
    mockBars.mock.calls.map(([all]) => all).filter((all) => all[0]?.x > all.at(-1)?.x).at(-1).slice().reverse();
  const plot = () => mockLine.mock.calls.map(([call]) => call).filter(({ max }) => max === 120).at(-1).padding;

  beforeEach(() => {
    mockTexts = [];
    mockLine.mockClear();
    mockBars.mockClear();
  });

  it("takes panels' height from the price plot and gives it back", async () => {
    const line = <MovingAverage period={1} />;
    const { update } = await show(line);
    expect(plot()).toMatchObject({ top: 10, bottom: 30 });

    await update(<>{line}<Rsi /><Volume height={50} position="top" /></>);
    expect(plot()).toMatchObject({ top: 60, bottom: 102 });

    // Moving and resizing one.
    await update(<>{line}<Rsi /><Volume height={40} /></>);
    expect(plot()).toMatchObject({ top: 10, bottom: 142 });

    mockLine.mockClear();
    await update(line);
    expect(plot()).toMatchObject({ top: 10, bottom: 30 });
  });

  it("stacks panels downwards on either side", async () => {
    const panel = (position: "top" | "bottom", height: number) => (
      <IndicatorPanel position={position} height={height}>
        <Indicator compute={closes} />
      </IndicatorPanel>
    );
    const boxes = () => {
      const seen = mockLine.mock.calls.slice(-2).map(([{ padding }]) => [padding.top, 400 - padding.bottom]);
      return seen.sort(([a], [b]) => a - b);
    };
    // Each keeps 20 px at the top for its legend and 4 px at the bottom.
    const { update } = await show(<>{panel("bottom", 60)}{panel("bottom", 80)}</>);
    expect(boxes()).toEqual([[250, 286], [310, 366]]);
    await update(<>{panel("top", 60)}{panel("top", 80)}</>);
    expect(boxes()).toEqual([[30, 66], [90, 146]]);
  });

  it("fits a panel to its own values, never the price range or its scale", async () => {
    await show(
      <IndicatorPanel guides={[500]}>
        <Indicator compute={(prices) => prices.map(({ value: close }) => -close)} />
      </IndicatorPanel>,
      { priceScale: "logarithmic" },
    );
    expect(mockLine.mock.lastCall[0]).toMatchObject({ min: -120, max: 500, isLog: false });
    expect(mockInputs.indicatorRanges!.get()).toEqual({});
  });

  it("holds on to fixed ends and copes with a flat line", async () => {
    const line = <Indicator compute={(prices) => prices.map(() => 7)} />;
    const { update } = await show(<IndicatorPanel min={0} max={10}>{line}</IndicatorPanel>);
    expect(mockLine.mock.lastCall[0]).toMatchObject({ min: 0, max: 10 });
    await update(<IndicatorPanel>{line}</IndicatorPanel>);
    expect(mockLine.mock.lastCall[0]).toMatchObject({ min: 6, max: 8 });
  });

  it("draws volume from the panel's floor, under its candle", async () => {
    await show(<Volume height={74} />);
    // 50 px for 1500, so the first bar is 5 / 30 px high.
    const drawn = bars();
    expect(drawn.map(({ up }) => up)).toEqual([true, false, true, false]);
    expect(drawn.map(({ h }) => Number(h.toFixed(2)))).toEqual([0.17, 0.33, 0.67, 50]);
    expect(drawn.map(({ y, h }) => Math.round(y + h))).toEqual([366, 366, 366, 366]);
    expect(drawn.map(({ x, w }) => Math.round(x + w / 2))).toEqual([70, 170, 270, 370]);
  });

  it("draws negative bars down from zero, in line mode too", async () => {
    await show(
      <IndicatorPanel height={74}>
        <IndicatorBars compute={(prices) => prices.map((_, i) => (i === 0 ? 3 : -2))} />
      </IndicatorPanel>,
      { mode: "line", data: makeMutable([{ time: 905, value: 100 }, { time: 935, value: 104 }]) },
    );
    const [, second] = bars();
    expect(second).toMatchObject({ up: false });
    expect([second.y, second.h].map(Math.round)).toEqual([346, 20]);
  });

  it("names each panel and its latest values, then those at the crosshair", async () => {
    await show(<><Volume /><IndicatorPanel label="Close"><Indicator compute={closes} color="red" /></IndicatorPanel></>);
    expect(words()).toEqual(expect.arrayContaining(["Vol", "1.50K", "Close", "115.00"]));
    await holdAt(914);
    expect(words()).toEqual(expect.arrayContaining(["Vol", "10.00", "Close", "105.00"]));
    expect(texts().find(({ text }) => text === "105.00")!.color).toBe("red");
  });

  it("shows a dash where an indicator has no value yet", async () => {
    await show(<Rsi period={2} />);
    await holdAt(905);
    expect(words()).toEqual(expect.arrayContaining(["RSI 2", "–"]));
  });

  it("labels guides in the price axis gutter", async () => {
    const { update } = await show(<Rsi />);
    const guide = () => texts().find(({ text }) => text === "70");
    expect(guide()!.x).toBeGreaterThan(420);
    mockTexts = [];
    await update(<Rsi />, { yAxis: { side: "left" }, insets: { ...INSETS, left: 60 } });
    expect(guide()!.x).toBeLessThan(60);
    mockTexts = [];
    await update(<Rsi />, { yAxis: false });
    expect(guide()).toBeUndefined();
  });

  it.each(["candle", "line"] as const)("adds the price plot's indicators to the %s tooltip", async (mode) => {
    await show(
      <><MovingAverage period={1} color="orange" /><Indicator compute={closes} /><Volume /></>,
      { mode },
    );
    const plain = mockCrosshair.tooltipLayout.get();
    expect(plain.indicatorRows).toBeUndefined();
    await holdAt(925);
    const { indicatorRows, y, h, x, w } = mockCrosshair.tooltipLayout.get();
    // The unlabelled one and the panel's value stay out.
    const reading = mode === "candle" ? "120.0" : "102.9";
    expect(indicatorRows).toMatchObject([{ text: `MA 1 ${reading}`, color: "orange" }]);
    const [row] = indicatorRows!;
    expect(row.y).toBeLessThan(y + h);
    expect(row.y).toBeGreaterThan(y + h - 12);
    expect(row.x).toBeGreaterThan(x);
    expect(row.x + row.text.length * 7).toBeLessThan(x + w);
    expect(texts()).toContainEqual(row);
  });

  it("keeps panel legends out from under the tooltip's text", async () => {
    const { root } = await show(<Rsi />);
    const hole = () => root!.queryAll((node) => node.props.invertClip === true)[0]?.props.clip;
    expect(hole().get()).toMatchObject({ width: 0, height: 0 });
    await holdAt(925);
    await act(async () => {
      mockCrosshair.crosshairOpacity.set(1);
      runMapperPass(3);
    });
    const { x, y, w, h } = mockCrosshair.tooltipLayout.get();
    expect(w).toBeGreaterThan(0);
    expect(hole().get()).toEqual({ x, y, width: w, height: h });
  });

  it("leaves indicators out of a tooltip that only shows the time", async () => {
    await show(<MovingAverage period={1} />, { mode: "line", scrub: { tooltipShowValue: false } });
    await holdAt(925);
    expect(mockCrosshair.tooltipLayout.get().indicatorRows).toEqual([]);
  });

  it("hands every labelled value to onScrub and renderTooltip", async () => {
    jest.useFakeTimers();
    const onScrub = jest.fn();
    let tooltip!: TooltipRenderProps;
    const renderTooltip = (props: TooltipRenderProps) => {
      tooltip = props;
      return null;
    };
    const { update } = await show(<><MovingAverage period={1} /><Macd fast={1} slow={2} signal={1} /></>, {
      onScrub, renderTooltip,
    });
    await holdAt(925);
    await act(async () => jest.runOnlyPendingTimers());
    const { indicators } = onScrub.mock.lastCall![0];
    expect(indicators.map(({ label }: { label: string }) => label)).toEqual(["MA 1", "Histogram", "MACD", "Signal"]);
    expect(indicators[0]).toEqual({ label: "MA 1", value: 120 });
    expect(tooltip.indicators.get()).toEqual(indicators);

    await update(null);
    await holdAt(915);
    await act(async () => jest.runOnlyPendingTimers());
    expect(onScrub.mock.lastCall![0]).not.toHaveProperty("indicators");
    jest.useRealTimers();
  });

  it("keeps dragging the time axis below the panels", async () => {
    const usePanScroll = jest.spyOn(require("../src/hooks/usePanScroll"), "usePanScroll");
    await show(<Rsi />, { timeScroll: { gesture: "axisDrag" } });
    expect(usePanScroll.mock.lastCall![0]).toMatchObject({ padding: { bottom: 102 }, panelsBelow: 72 });
    usePanScroll.mockRestore();
  });

  it("puts the order ticket's time on the time axis, below volume and panels", async () => {
    await show(<Rsi />, { volume: { maxHeight: 50 }, scrubAction: { timeBadge: true }, insets: { left: 20, right: 60 } });
    await act(async () => {
      mockCrosshair.lockX!.set(100);
      mockCrosshair.lockActive!.set(true);
      runMapperPass(3);
    });
    const badge = mockCrosshair.timeBadge!.get();
    expect(badge.visible).toBe(true);
    expect(badge.y).toBeGreaterThan(400 - 40);
  });

  it("refuses bars on the price scale", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    await expect(async () => render(chart(<IndicatorBars compute={closes} />))).rejects.toThrow("inside an IndicatorPanel");
  });
});
