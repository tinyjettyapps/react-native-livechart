import { act, fireEvent, render } from "@testing-library/react-native";
import { Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import type { CandlePoint, LiveChartProps } from "react-native-livechart";
import { makeMutable } from "react-native-reanimated";

import HyperliquidScreen from "../../app/demo/hyperliquid";
import type { useLiveChartEngine } from "../../packages/react-native-livechart/src/core/useLiveChartEngine";
import { installMapperRegistry, runMapperPass } from "../../packages/react-native-livechart/tests/support/mapperRuns";

installMapperRegistry();
let mockEngine: ReturnType<typeof useLiveChartEngine>;
jest.mock("../../packages/react-native-livechart/src/core/useLiveChartEngine", () => {
  const actual = jest.requireActual("../../packages/react-native-livechart/src/core/useLiveChartEngine");
  return { ...actual, useLiveChartEngine: (config: unknown) => (mockEngine = actual.useLiveChartEngine(config)) };
});
const mockProps = jest.fn();
jest.mock("react-native-livechart", () => {
  const actual = jest.requireActual("react-native-livechart");
  return {
    ...actual,
    LiveChart: (props: object) => {
      mockProps(props);
      return <actual.LiveChart {...props} />;
    },
  };
});
jest.mock("../../demo-lib/DemoScreen", () => ({
  DemoScreen: ({ pinned, chart, children }: Record<string, ReactNode>) => <>{pinned}{chart}{children}</>,
}));

// Two days of 1m candles, the second one twice as heavy.
const DAY = 86_400;
const START = Math.floor(1_796_600_000 / DAY) * DAY;
const mockCandle = (i: number): CandlePoint =>
  ({ time: START + i * 60, open: 100, close: 100 + (i % 7), high: 110, low: 90, volume: i < 1440 ? 1 : 2 });
const mockFeed = {
  candles: makeMutable(Array.from({ length: 2880 }, (_, i) => mockCandle(i))),
  liveCandle: makeMutable<CandlePoint | null>(mockCandle(2880)),
  closes: makeMutable(Array.from({ length: 2880 }, (_, i) => ({ time: START + i * 60 + 60, value: 100 + (i % 7) }))),
  ticks: makeMutable([{ time: START + DAY, value: 100 }]),
  value: makeMutable(100),
  stats: makeMutable<{ previousPrice: number; volume: number; funding: number } | null>(null),
  status: "live", historyState: "idle", isLoaded: true, isPriced: true, handleVisibleRange: jest.fn(),
};
const mockUse = jest.fn((_coin: string, _interval: string) => mockFeed);
jest.mock("../../demo-lib/useHyperliquid", () => ({
  useHyperliquid: (coin: string, interval: string) => mockUse(coin, interval),
}));

const props = (): LiveChartProps => mockProps.mock.lastCall![0];
function flat(node: ReactNode): ReactElement<Record<string, never>>[] {
  if (Array.isArray(node)) return node.flatMap(flat);
  if (!isValidElement<{ children?: ReactNode }>(node)) return [];
  if (node.type === Fragment) return flat(node.props.children);
  return [node as never, ...flat(node.props.children)];
}
const shown = () => flat(props().children).map(({ type }) => (type as { name: string }).name);
const text = (format: ((time: number) => string) | undefined, ...date: [number, number, number, number?, number?, number?]) =>
  format!(new Date(...date).getTime() / 1000);

beforeEach(() => {
  jest.useFakeTimers({ now: (START + 2880 * 60) * 1000 });
  mockProps.mockClear();
});
afterEach(() => jest.useRealTimers());

async function open() {
  const screen = await render(<HyperliquidScreen />);
  await act(async () => {
    mockEngine.canvasWidth.set(366);
    mockEngine.canvasHeight.set(396);
    runMapperPass(3);
  });
  return { ...screen, press: (label: string) => fireEvent.press(screen.getByText(label)) };
}

it("opens on candles, and keeps the place and zoom when the chart type or indicators change", async () => {
  const { press } = await open();
  expect(props().mode).toBe("candle");
  expect(shown()).toEqual(["Volume"]);
  const height = props().minHeight!;

  const viewEnd = START + 1000 * 60;
  await act(async () => {
    mockEngine.viewEnd.set(viewEnd);
    mockEngine.viewWindow.set(3000);
  });
  const isKept = () => expect([mockEngine.viewEnd.get(), mockEngine.viewWindow.get()]).toEqual([viewEnd, 3000]);
  for (const label of ["RSI", "MACD", "Average 20", "Bollinger", "VWAP"]) {
    await press(label);
    isKept();
  }
  // The panels come on top of the price's height.
  expect(props().minHeight).toBe(height + 160);
  expect(shown()).toEqual(["BollingerBands", "MovingAverage", "Vwap", "Volume", "Rsi", "Macd"]);

  await press("Line");
  isKept();
  expect(props().mode).toBe("line");
  expect(props().data).toBe(mockFeed.closes);
  expect(shown()).toEqual(["BollingerBands", "MovingAverage", "Indicator", "IndicatorPanel", "IndicatorBars", "Rsi", "Macd"]);
  await press("Candles");
  isKept();
});

it("goes back to live for another market, interval, and live trades", async () => {
  const { press } = await open();
  for (const [label, coin, interval] of [
    ["5m", "BTC", "5m"], ["ETH", "ETH", "5m"], ["Live trades", "ETH", "1m"], ["Candles", "ETH", "5m"],
  ]) {
    await act(async () => mockEngine.viewEnd.set(START + 1000 * 60));
    expect(mockEngine.viewEnd.get()).not.toBeNull();
    await press(label);
    await act(() => jest.advanceTimersByTime(1000));
    expect(mockEngine.viewEnd.get()).toBeNull();
    expect(mockUse).toHaveBeenLastCalledWith(coin, interval);
    if (label === "Live trades") {
      expect(props().data).toBe(mockFeed.ticks);
      expect(shown()).toEqual([]);
    }
  }
});

it("reads volume and VWAP of the line from its candles", async () => {
  const { press } = await open();
  await press("VWAP");
  await press("Line");
  const compute = (name: string) =>
    (flat(props().children).find(({ type }) => (type as { name: string }).name === name)!.props.compute as () => number[])();
  const all = mockFeed.candles.get();
  expect(compute("IndicatorBars")).toEqual(all.map(({ volume }) => volume));
  const vwap = compute("Indicator");
  expect(vwap).toHaveLength(all.length);
  const typical = (i: number) => (110 + 90 + all[i].close) / 3;
  expect(vwap[1]).toBeCloseTo((typical(0) + typical(1)) / 2, 10);
  // Starts again at midnight UTC.
  expect(vwap[1440]).toBeCloseTo(typical(1440), 10);
});

it("shows the full date under the finger, and a short one on the axis with the day where it changes", async () => {
  const { press } = await open();
  expect(text((props().scrub as { formatTime: never }).formatTime, 2026, 11, 7, 23, 45)).toBe("7 Dec 2026 23:45");
  expect(text(props().formatTime, 2026, 11, 7, 23, 45)).toBe("23:45");
  expect(text(props().formatTime, 2026, 11, 8, 0, 0)).toBe("8 Dec");
  // One date a day: the long label would push its neighbours out.
  expect(text(props().formatTime, 2026, 11, 8, 0, 10)).toBe("00:10");

  await press("15m");
  await act(async () => props().onVisibleRangeChange!({ startSec: START, endSec: START + 42 * 900, following: true }));
  expect(text(props().formatTime, 2026, 11, 8, 3)).toBe("8 Dec 03:00");
  expect(text(props().formatTime, 2026, 11, 8, 7)).toBe("07:00");
  await act(async () => props().onVisibleRangeChange!({ startSec: START, endSec: START + 2 * DAY, following: true }));
  expect(text(props().formatTime, 2026, 11, 8, 8)).toBe("8 Dec 08:00");
  await act(async () => props().onVisibleRangeChange!({ startSec: START, endSec: START + 7 * DAY, following: true }));
  expect(text(props().formatTime, 2020, 11, 8, 8)).toBe("8 Dec 2020");

  await press("Live trades");
  expect(text((props().scrub as { formatTime: never }).formatTime, 2026, 11, 7, 23, 45, 6)).toBe("7 Dec 2026 23:45:06");
});

it("updates the header with the price, and never renders the chart for it", async () => {
  const screen = await open();
  const before = mockProps.mock.calls.length;
  await act(async () => {
    mockFeed.stats.set({ previousPrice: 100, volume: 2e9, funding: 0.0001 });
    for (let i = 0; i < 6; i++) {
      mockFeed.value.set(100 + i);
      mockFeed.liveCandle.set({ ...mockCandle(2880), close: 100 + i });
      runMapperPass(1);
      jest.advanceTimersByTime(50);
    }
  });
  expect(screen.getByText("+5.00% 24h")).toBeTruthy();
  expect(mockProps.mock.calls.length).toBe(before);
  // A window that moves on by itself does not either.
  await act(async () => {
    for (let i = 0; i < 5; i++) {
      props().onVisibleRangeChange!({ startSec: START + i, endSec: START + i + 42 * 60, following: true });
    }
  });
  expect(mockProps.mock.calls.length).toBe(before);
}, 20_000);
