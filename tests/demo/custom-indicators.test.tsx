import { act, fireEvent, render } from "@testing-library/react-native";
import { Children, type ReactElement, type ReactNode } from "react";
import type { SeriesConfig } from "react-native-livechart";
import CustomIndicatorsScreen from "../../app/demo/custom-indicators";

jest.mock("../../demo-lib/DemoScreen", () => ({
  DemoScreen: ({ chart, children }: { chart: ReactNode; children: ReactNode }) => <>{chart}{children}</>,
}));
const mockChart = jest.fn();
jest.mock("react-native-livechart", () => ({
  LiveChart: (props: object) => {
    mockChart("one", props);
    return null;
  },
  LiveChartSeries: (props: object) => {
    mockChart("series", props);
    return null;
  },
  createIndicator: (options: object) => Object.assign(() => null, { options }),
  ema: (period: number) => `ema ${period}`,
}));

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

interface Options {
  params: Record<string, number>;
  label: (params: object) => string;
  lookback: number | ((params: object) => number);
  inputs?: (params: object) => object;
  value: (prices: object[], i: number, params: object, inputs?: object) => number | null;
}
const chart = () => mockChart.mock.lastCall as [string, { children: ReactElement<{ children: ReactNode }>; [name: string]: any }];
/** The indicators in the chart, as they would name themselves. */
const shown = () =>
  (Children.toArray(chart()[1].children.props.children) as ReactElement<Record<string, unknown>>[]).map(({ type, props }) => {
    const { options } = type as unknown as { options: Options };
    const params = { ...options.params, ...(props.period ? { period: props.period } : {}) };
    return { name: options.label(params), seriesId: props.seriesId, options, params };
  });
const names = () => shown().map(({ name }) => name);

it("switches each indicator, its period, and the chart and coin it reads", async () => {
  const screen = await render(<CustomIndicatorsScreen />);
  const press = (label: string) => fireEvent.press(screen.getByText(label));
  expect(chart()[0]).toBe("one");
  expect(names()).toEqual(["High 10", "EMA 9 - 21"]);
  await press("50");
  await press("Change 12");
  expect(names()).toEqual(["High 50", "EMA 9 - 21", "Change 12"]);

  expect(screen.queryByText("Indicators read")).toBeNull();
  await press("BTC and ETH, in percent");
  expect(chart()[0]).toBe("series");
  expect(chart()[1].priceScale).toBe("percentage");
  expect(shown().map(({ seriesId }) => seriesId)).toEqual(["BTC", "BTC", "BTC"]);
  await press("ETH");
  expect(shown().map(({ seriesId }) => seriesId)).toEqual(["ETH", "ETH", "ETH"]);

  await press("Highest");
  await press("EMA 9 - 21");
  await press("Change 12");
  expect(names()).toEqual([]);
  expect(screen.queryByText("20")).toBeNull();
});

it("keeps prices moving in both charts, and a hidden coin hidden", async () => {
  const screen = await render(<CustomIndicatorsScreen />);
  const { liveCandle } = chart()[1];
  const before = liveCandle.get();
  await act(() => jest.advanceTimersByTime(250));
  expect(liveCandle.get()).not.toEqual(before);

  await fireEvent.press(screen.getByText("BTC and ETH, in percent"));
  const { series } = chart()[1];
  const all = (): SeriesConfig[] => series.get();
  series.set(all().map((item) => ({ ...item, visible: item.id !== "ETH" })));
  const { value } = all()[1];
  await act(() => jest.advanceTimersByTime(250));
  expect(all().map(({ visible }) => visible)).toEqual([true, false]);
  expect(all()[1].value).not.toBe(value);
});

it("calculates what its labels say, from no more prices than its lookback", async () => {
  const screen = await render(<CustomIndicatorsScreen />);
  await fireEvent.press(screen.getByText("Change 12"));
  const [highest, trend, change] = shown();
  const prices = Array.from({ length: 30 }, (_, i) => ({ high: 200 - i, value: 100 + i }));
  /** Reads `prices` only as far back as the indicator says. */
  const read = ({ options, params }: typeof highest, i: number) => {
    const { lookback } = options;
    const back = typeof lookback === "function" ? lookback(params) : lookback;
    return options.value(prices.map((price, j) => (j < i - back || j > i ? { high: NaN, value: NaN } : price)), i, params);
  };
  expect([0, 5, 25].map((i) => read(highest, i))).toEqual([200, 200, 184]);
  expect(read(change, 11)).toBeNull();
  expect(read(change, 12)).toBeCloseTo(12);

  expect(trend.options.inputs!(trend.params)).toEqual({ fast: "ema 9", slow: "ema 21" });
  const inputs = { fast: [null, 5, 102], slow: [null, null, 100] };
  expect([0, 1, 2].map((i) => trend.options.value([], i, trend.params, inputs))).toEqual([null, null, 2]);
});
