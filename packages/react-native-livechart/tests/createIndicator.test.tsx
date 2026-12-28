import { act, render } from "@testing-library/react-native";
import React, { type ReactNode } from "react";
import { makeMutable, type SharedValue } from "react-native-reanimated";

import type { ColoredText } from "../src/components/ColoredTexts";
import type { SingleEngineState } from "../src/core/useLiveChartEngine";
import type { VolumeBar } from "../src/draw/volume";
import type { useCrosshair } from "../src/hooks/useCrosshair";
import { createIndicator } from "../src/components/createIndicator";
import { MovingAverage } from "../src/components/Indicator";
import { IndicatorPanel, Rsi } from "../src/components/IndicatorPanel";
import { LiveChart } from "../src/components/LiveChart";
import { atr, ema, rsi, sma } from "../src/math/customIndicator";
import { averageTrueRange, exponentialAverage, simpleAverage } from "../src/math/indicators";
import type { CandlePoint, IndicatorPrice, LiveChartPoint, LiveChartProps } from "../src/types";
import { installMapperRegistry, mapperCount, mapperRunsDuring, runMapperPass } from "./support/mapperRuns";

let mockEngine: SingleEngineState;
jest.mock("../src/core/useLiveChartEngine", () => {
  const actual = jest.requireActual("../src/core/useLiveChartEngine");
  return {
    ...actual,
    useLiveChartEngine: (config: unknown) => (mockEngine = actual.useLiveChartEngine(config)),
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
interface Line {
  points: LiveChartPoint[];
  min: number;
  max: number;
  padding: { top: number; bottom: number };
}
const mockLine = jest.fn<void, [Line]>();
jest.mock("../src/math/referenceLineSeries", () => {
  const actual = jest.requireActual("../src/math/referenceLineSeries");
  return {
    ...actual,
    buildReferenceLineSeriesPoints: (...args: unknown[]) => {
      mockLine({ points: args[0], min: args[3], max: args[4], padding: args[7] } as Line);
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
installMapperRegistry();

const calls = { count: 0 };
const Highest = createIndicator({
  params: { period: 2 },
  label: ({ period }) => `High ${period}`,
  lookback: ({ period }) => period - 1,
  value: (prices, i, { period }) => {
    "worklet";
    calls.count++;
    let high = prices[i].high;
    for (let j = Math.max(0, i - period + 1); j < i; j++) high = Math.max(high, prices[j].high);
    return high;
  },
});
const Close = createIndicator({
  label: "Close",
  value: (prices, i) => {
    "worklet";
    return prices[i].value;
  },
});
const Gap = createIndicator({
  params: { fast: 1, slow: 2 },
  label: ({ fast, slow }) => `Gap ${fast} ${slow}`,
  lookback: 0,
  inputs: ({ fast, slow }) => ({ fast: sma(fast), slow: sma(slow) }),
  value: (_, i, __, { fast, slow }) => {
    "worklet";
    const [a, b] = [fast[i], slow[i]];
    return a === null || b === null ? null : a - b;
  },
  type: "bars",
  panel: { height: 60, guides: [5] },
});

const bar = (time: number, open: number, close: number): CandlePoint => ({
  time, open, high: Math.max(open, close), low: Math.min(open, close), close, volume: 5,
});
const finished = [bar(900, 100, 110), bar(910, 110, 105), bar(920, 105, 120)];
const candles = makeMutable(finished);
const liveCandle = makeMutable<CandlePoint | null>(null);
const data = makeMutable([{ time: 900, value: 100 }, { time: 935, value: 104 }]);
const value = makeMutable(115);
const chart = (children: ReactNode, props: Partial<LiveChartProps> = {}) => (
  <LiveChart
    data={data} value={value} mode="candle" candles={candles} liveCandle={liveCandle} candleWidth={10} timeWindow={40}
    nowOverride={940} insets={{ left: 20, right: 60, top: 10, bottom: 30 }} formatValue={(price) => price.toFixed(1)} {...props}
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
    update: async (next: ReactNode) => {
      mockTexts = [];
      await view.rerender(chart(next, props));
      await settle();
    },
  };
}
const change = (write: () => void) => act(async () => { write(); runMapperPass(3); });
/** 10 px per second from x = 20. */
async function holdAt(time: number) {
  const { handlers } = mockCrosshair.gesture as unknown as {
    handlers: { onStart: (event: { x: number; y: number }) => void };
  };
  await change(() => handlers.onStart({ x: 20 + (time - 900) * 10, y: 80 }));
}
const drawn = () => mockLine.mock.lastCall![0].points.map(({ time, value: price }) => [time, price]);
const words = () => mockTexts.flatMap((all) => all.get()).map(({ text }) => text);

beforeEach(() => {
  mockTexts = [];
  mockLine.mockClear();
  mockBars.mockClear();
  candles.set(finished.slice());
  liveCandle.set(bar(930, 118, 115));
});

describe("a line", () => {
  it("draws what the formula says, with the parameters' defaults or the app's", async () => {
    const { update } = await show(<Highest />);
    expect(drawn()).toEqual([[905, 110], [915, 110], [925, 120], [935, 120]]);
    await update(<Highest period={1} />);
    expect(drawn()).toEqual([[905, 110], [915, 110], [925, 120], [935, 118]]);
    await update(<Highest period={4} />);
    await change(() => candles.set([bar(900, 100, 150), ...finished.slice(1)]));
    expect(drawn()).toEqual([[905, 150], [915, 150], [925, 150], [935, 150]]);
    await update(<Highest period={undefined} />);
    expect(drawn()).toEqual([[905, 150], [915, 150], [925, 120], [935, 120]]);
  });

  it("works out one value for a price, and none for a render with the same parameters", async () => {
    const { update } = await show(<Highest period={3} color="red" />);
    calls.count = 0;
    await change(() => liveCandle.set(bar(930, 120, 130)));
    expect(calls.count).toBe(1);
    expect(drawn().at(-1)).toEqual([935, 130]);
    await update(<Highest period={3} color="blue" intervals={[2, 2]} />);
    await change(() => mockEngine.timestamp.set(941));
    expect(calls.count).toBe(1);
    await update(<Highest period={4} color="blue" />);
    expect(calls.count).toBe(5);
  });

  it("notices a candle that is edited in place", async () => {
    await show(<Highest />);
    await change(() => candles.modify((all) => {
      "worklet";
      all[1] = { ...all[1], high: 300 };
      return all;
    }));
    expect(drawn()).toEqual([[905, 110], [915, 300], [925, 300], [935, 120]]);
  });

  it("takes the props of a line, and as much work per frame as a built-in one", async () => {
    const { root, unmount } = await show(<Highest color="#14b8a6" strokeWidth={3} opacity={0.4} />);
    const path = root!.queryAll((node) => node.props.color === "#14b8a6" && node.props.style === "stroke")[0];
    expect(path.props).toMatchObject({ strokeWidth: 3 });
    expect(root!.queryAll((node) => node.props.opacity === 0.4)).not.toHaveLength(0);
    const work = () => [mapperCount(), mapperRunsDuring(() => mockEngine.timestamp.set(mockEngine.timestamp.get() + 1))];
    const own = work();
    await unmount();
    await show(<MovingAverage />);
    expect(work()).toEqual(own);
  });

  it("shows its label and value in the tooltip and in onScrub", async () => {
    jest.useFakeTimers();
    const onScrub = jest.fn();
    const { update } = await show(<><Highest color="orange" /><Highest label="Top" /><Highest label="" /><Close /></>, { onScrub });
    await holdAt(925);
    await act(async () => jest.runOnlyPendingTimers());
    const shown = () => mockCrosshair.tooltipLayout.get().indicatorRows!.map(({ text }) => text);
    expect(shown()).toEqual(["High 2 120.0", "Top 120.0", "Close 120.0"]);
    expect(onScrub.mock.lastCall![0].indicators).toEqual([
      { label: "High 2", value: 120 }, { label: "Top", value: 120 }, { label: "Close", value: 120 },
    ]);
    await update(<Highest period={3} />);
    await holdAt(915);
    expect(shown()).toEqual(["High 3 110.0"]);
    await update(null);
    await holdAt(925);
    await act(async () => jest.runOnlyPendingTimers());
    expect(onScrub.mock.lastCall![0]).not.toHaveProperty("indicators");
    jest.useRealTimers();
  });

  it("goes into a panel of the app's, and leaves nothing behind", async () => {
    const { update } = await show(<Highest />);
    const plot = mockLine.mock.lastCall![0].padding;
    await update(<IndicatorPanel label="Mine" height={50}><Highest /></IndicatorPanel>);
    expect(mockLine.mock.lastCall![0]).toMatchObject({ min: 110, max: 120 });
    expect(mockLine.mock.lastCall![0].padding).not.toEqual(plot);
    expect(words()).toEqual(expect.arrayContaining(["Mine", "120.00"]));
    await update(null);
    calls.count = 0;
    await change(() => liveCandle.set(bar(930, 120, 125)));
    expect(calls.count).toBe(0);
    await update(<Highest />);
    expect(mockLine.mock.lastCall![0].padding).toEqual(plot);
    expect(drawn().at(-1)).toEqual([935, 125]);
  });
});

// In a browser, a write from the JS side goes through at once and the end of a mapper waits its turn.
it("leaves nothing in the tooltip when a price arrives while it is taken away", async () => {
  const { update } = await show(<><Highest /><MovingAverage period={2} /></>);
  await holdAt(925);
  expect(words().join()).toMatch(/High 2 .*MA 2 /);
  const threads = require("react-native-worklets/lib/module/threads.native");
  const { scheduleOnUI } = threads;
  const waiting: (() => void)[] = [];
  threads.scheduleOnUI = (fn: (...args: unknown[]) => void, ...args: unknown[]) => waiting.push(() => fn(...args));
  await update(<MovingAverage period={2} />);
  await change(() => liveCandle.set(bar(930, 118, 117)));
  threads.scheduleOnUI = scheduleOnUI;
  await change(() => waiting.forEach((run) => run()));
  await holdAt(926);
  expect(words().join()).toContain("MA 2 ");
  expect(words().join()).not.toContain("High 2 ");
});

describe("bars in a panel of their own", () => {
  const heights = () => {
    const all = mockBars.mock.calls.map(([bars]) => bars).filter((bars) => bars[0]?.x > bars.at(-1)?.x!).at(-1)!;
    return all.slice().reverse().map(({ up, h }) => (up ? 1 : -1) * Number(h.toFixed(1)));
  };

  it("draws them from its inputs, at the height it was given", async () => {
    const { update } = await show(<Gap />);
    // Closes 110, 105, 120, 115 are 2.5 from their average of two. 60 px less 24 fit -2.5 to 7.5.
    expect(heights()).toEqual([-9, 27, -9]);
    expect(words()).toEqual(expect.arrayContaining(["Gap 1 2", "-2.50", "5"]));
    await update(<Gap height={84} guides={[2.5]} label="Other" />);
    expect(heights()).toEqual([-15, 45, -15]);
    expect(words()).toEqual(expect.arrayContaining(["Other", "2.50"]));
    await update(<Gap slow={3} upColor="lime" colorBy="candle" height={undefined} />);
    // 8.33 and 1.67 above their average of three. The last candle fell.
    expect(heights()).toEqual([36, -7.2]);
    expect(words()).toContain("Gap 1 3");
  });

  it("follows a price, and reads each panel's value at the crosshair", async () => {
    await show(<Gap />);
    await change(() => liveCandle.set(bar(930, 120, 130)));
    expect(words()).toContain("5.00");
    await holdAt(914);
    expect(words()).toContain("-2.50");
  });

  it("gives the space back when it goes", async () => {
    const plot = () => mockLine.mock.calls.map(([line]) => line).filter(({ max }) => max === 120).at(-1)!.padding;
    const { update } = await show(<><Close /><Gap position="top" /></>);
    expect(plot()).toMatchObject({ top: 70, bottom: 30 });
    await update(<Close />);
    expect(plot()).toMatchObject({ top: 10, bottom: 30 });
  });
});

it("reads the same inputs as the built-in indicators show", async () => {
  const all = Array.from({ length: 40 }, (_, i) => bar(540 + i * 10, 100 + 9 * Math.sin(i), 100 + 9 * Math.sin(i + 1)));
  candles.set(all);
  liveCandle.set(null);
  const seen: Record<string, (number | null)[]> = {};
  const Reader = createIndicator({
    inputs: () => ({ mean: sma(5), smooth: ema(5), strength: rsi(5), range: atr(5) }),
    value: (_, i, __, inputs) => {
      "worklet";
      for (const [name, values] of Object.entries(inputs)) (seen[name] ??= [])[i] = values[i];
      return inputs.strength[i];
    },
    panel: true,
  });
  await show(<Rsi period={5} />);
  const builtIn = drawn();
  await show(<Reader />);
  expect(drawn()).toEqual(builtIn);
  const prices: IndicatorPrice[] = all.map(({ close, volume = 0, ...rest }) => ({ ...rest, value: close, volume }));
  expect(seen.mean).toEqual(simpleAverage(prices, 5));
  expect(seen.smooth).toEqual(exponentialAverage(prices, 5));
  expect(seen.range).toEqual(averageTrueRange(prices, 5));
});

/** Checked by `npm run typecheck`: an error that is expected but doesn't come is one too. */
export function types() {
  const first = (prices: readonly IndicatorPrice[]) => prices[0].value;
  const Mixed = createIndicator({
    params: { period: 10, isOn: true, name: "a", mode: "fast" as "fast" | "slow" },
    value: (prices, i, { period, isOn, name }) => {
      const isText: string = name;
      return isOn === false ? null : prices[i].high * period + isText.length;
    },
  });
  const Boxed = createIndicator({ value: (prices) => first(prices), panel: true });
  return [
    <Mixed key="a" period={3} isOn={false} name="b" mode="slow" color="red" seriesId="eth" intervals={[1, 2]} />,
    <Boxed key="b" height={50} position="top" min={0} onResize={() => {}} color="red" />,
    <Gap key="c" colorBy="candle" downColor="red" fast={3} height={3} />,
    // @ts-expect-error no such parameter
    <Highest key="d" perid={1} />,
    // @ts-expect-error a number
    <Highest key="e" period="1" />,
    // @ts-expect-error not one of the two
    <Mixed key="f" mode="other" />,
    // @ts-expect-error it has no panel
    <Highest key="g" height={50} />,
    // @ts-expect-error bars have no dashes
    <Gap key="h" intervals={[1, 2]} />,
    createIndicator({
      inputs: () => ({ fast: ema(3) }),
      // @ts-expect-error no such input
      value: (_, i, __, inputs) => inputs.slow[i],
    }),
    // @ts-expect-error may be null
    createIndicator({ inputs: () => ({ fast: ema(3) }), value: (_, i, __, { fast }) => fast[i] * 2 }),
    // @ts-expect-error the list is the chart's own
    createIndicator({ value: (prices) => prices.pop()!.value }),
    // @ts-expect-error only numbers, strings and booleans
    createIndicator({ params: { list: [1] }, value: first }),
    // @ts-expect-error a panel has no such option
    createIndicator({ value: first, panel: { height: 40, heigth: 50 } }),
    // @ts-expect-error neither of the two
    createIndicator({ value: first, type: "dots" }),
  ];
}
