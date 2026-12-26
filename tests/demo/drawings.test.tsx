import { act, fireEvent, render } from "@testing-library/react-native";
import { Children, type ReactElement, type ReactNode } from "react";
import type { TrendLineProps } from "react-native-livechart";
import DrawingsScreen from "../../app/demo/drawings";

jest.mock("../../demo-lib/DemoScreen", () => ({
  DemoScreen: ({ chart, children }: { chart: ReactNode; children: ReactNode }) => <>{chart}{children}</>,
}));
const mockChart = jest.fn();
jest.mock("react-native-livechart", () => ({
  LiveChart: (props: object) => {
    mockChart(props);
    return null;
  },
  TrendLine: "TrendLine", FibonacciLevels: "FibonacciLevels",
}));

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const shown = () =>
  Children.toArray(mockChart.mock.lastCall[0].children) as ReactElement<TrendLineProps>[];
const ends = { from: { time: 1, value: 2 }, to: { time: 3, value: 4 } };

it("arms one tool at a time, keeps what was drawn and clears it", async () => {
  const screen = await render(<DrawingsScreen />);
  expect(shown()).toEqual([]);
  await fireEvent.press(screen.getByText("Trend line"));
  await fireEvent.press(screen.getByText("Fibonacci"));
  expect(shown().map(({ type, props }) => [type, props.from])).toEqual([["FibonacciLevels", undefined]]);

  await act(async () => shown()[0].props.onChange!(ends));
  expect(shown()[0].props).toMatchObject(ends);
  await act(() => jest.advanceTimersByTime(1));
  await fireEvent.press(screen.getByText("Trend line"));
  expect(shown().map(({ props }) => props.from)).toEqual([ends.from, undefined]);

  // Pressed again, the tool goes away and the drawing stays.
  await fireEvent.press(screen.getByText("Trend line"));
  expect(shown()).toHaveLength(1);
  await fireEvent.press(screen.getByText("Clear"));
  expect(shown()).toEqual([]);
});
