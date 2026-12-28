import { act, fireEvent, render } from "@testing-library/react-native";
import { Children, type ReactElement, type ReactNode } from "react";
import IndicatorsScreen from "../../app/demo/indicators";

jest.mock("../../demo-lib/DemoScreen", () => ({
  DemoScreen: ({ chart, children }: { chart: ReactNode; children: ReactNode }) => <>{chart}{children}</>,
}));
const mockChart = jest.fn();
jest.mock("react-native-livechart", () => ({
  LiveChart: (props: object) => {
    mockChart(props);
    return null;
  },
  createIndicator: (options: object) => Object.assign(() => null, { options }),
  ema: (period: number) => `ema ${period}`,
  BollingerBands: "BollingerBands", MovingAverage: "MovingAverage", Vwap: "Vwap",
  Volume: "Volume", Rsi: "Rsi", Macd: "Macd", Stochastic: "Stochastic", Atr: "Atr",
}));

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const props = () => mockChart.mock.lastCall[0];
type Value = (prices: object[], i: number, params: object, inputs: object) => number | null;
interface Options { params: Record<string, number>; label: (params: object) => string; inputs: (params: object) => object; value: Value }
const own = (type: unknown) => (type as { options?: Options }).options;
/** Those made in the screen by the label they get. */
const nameOf = (type: unknown) => own(type)?.label(own(type)!.params) ?? type;
const shown = () => (Children.toArray(props().children) as ReactElement[]).map(({ type }) => nameOf(type));

it("adds and removes each indicator while prices keep moving", async () => {
  const screen = await render(<IndicatorsScreen />);
  expect(shown()).toEqual(["BollingerBands", "MovingAverage", "Volume", "Rsi"]);

  await fireEvent.press(screen.getByText("Bollinger"));
  await fireEvent.press(screen.getByText("VWAP"));
  await fireEvent.press(screen.getByText("Highest 10"));
  expect(shown()).toEqual(["MovingAverage", "Vwap", "High 10", "Volume", "Rsi"]);

  await fireEvent.press(screen.getByText("MACD"));
  await fireEvent.press(screen.getByText("Stochastic"));
  await fireEvent.press(screen.getByText("ATR"));
  await fireEvent.press(screen.getByText("Trend"));
  await fireEvent.press(screen.getByText("Above"));
  await fireEvent.press(screen.getByText("Line"));
  const panels = (Children.toArray(props().children) as ReactElement<{ position?: string; resizable?: boolean }>[]).slice(-5);
  expect(panels.map(({ type, props: { position } }) => [nameOf(type), position])).toEqual([
    ["Rsi", "top"], ["Macd", "top"], ["Stochastic", "top"], ["Atr", "top"], ["Trend 9 21", "top"],
  ]);
  expect(panels.every(({ props: { resizable } }) => resizable)).toBe(true);

  const before = props().liveCandle.get();
  await act(() => jest.advanceTimersByTime(250));
  expect(props().liveCandle.get()).not.toEqual(before);
});

it("calculates its own formulas: the last ten highs, and one average against another", async () => {
  const screen = await render(<IndicatorsScreen />);
  await fireEvent.press(screen.getByText("Highest 10"));
  await fireEvent.press(screen.getByText("Trend"));
  const [highest, trend] = (Children.toArray(props().children) as ReactElement[]).flatMap(({ type }) => own(type) ?? []);
  const highs = [9, 1, 2, 3, 4, 5, 6, 7, 8, 1, 1].map((high) => ({ high }));
  expect([0, 9, 10].map((i) => highest.value(highs, i, highest.params, {}))).toEqual([9, 9, 8]);
  expect(trend.inputs(trend.params)).toEqual({ fast: "ema 9", slow: "ema 21" });
  const inputs = { fast: [null, 5, 102], slow: [null, null, 100] };
  expect([0, 1].map((i) => trend.value([], i, trend.params, inputs))).toEqual([null, null]);
  expect(trend.value([], 2, trend.params, inputs)).toBeCloseTo(2);
});
