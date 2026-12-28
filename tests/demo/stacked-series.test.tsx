import { act, fireEvent, render } from "@testing-library/react-native";
import type { ReactNode } from "react";
import type { SeriesConfig } from "react-native-livechart";
import StackedSeriesScreen from "../../app/demo/stacked-series";

jest.mock("../../demo-lib/DemoScreen", () => ({
  DemoScreen: ({ chart, children }: { chart: ReactNode; children: ReactNode }) => <>{chart}{children}</>,
}));
jest.mock("react-native-livechart/series", () => {
  const { View } = require("react-native");
  return { LiveChartSeries: (props: object) => <View {...props} testID="chart" /> };
});

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it("stacks each view's candles and lines, and keeps hidden series hidden", async () => {
  const screen = await render(<StackedSeriesScreen />);
  const props = () => screen.getByTestId("chart").props;
  const series = (): SeriesConfig[] => props().series.get();
  const kinds = () => series().map(({ id, candles }) => `${id} ${candles ? "candles" : "line"}`);

  expect(kinds()).toEqual(["BTC candles", "Avg 7 line", "Avg 25 line"]);
  expect(props().priceScale).toBe("linear");

  await fireEvent.press(screen.getByText("ETH candles"));
  expect(kinds()).toEqual(["BTC candles", "ETH candles"]);
  expect(props().priceScale).toBe("percentage");

  await fireEvent.press(screen.getByText("ETH + SOL"));
  expect(kinds()).toEqual(["BTC candles", "ETH candles", "SOL line"]);

  props().series.set(series().map((item) => ({ ...item, visible: item.id !== "ETH" })));
  const before = series()[0].liveCandle;
  await act(() => jest.advanceTimersByTime(250));
  expect(series().map(({ visible }) => visible)).toEqual([true, false, true]);
  expect(series()[0].liveCandle).not.toEqual(before);
});
