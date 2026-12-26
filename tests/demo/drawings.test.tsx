import { act, fireEvent, render } from "@testing-library/react-native";
import { Children, type ReactElement, type ReactNode } from "react";
import type { HorizontalLineProps, TrendLineProps } from "react-native-livechart";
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
  HorizontalLine: "HorizontalLine", Rectangle: "Rectangle", Measure: "Measure",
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

it("keeps a price for a level and two ends for the other tools", async () => {
  const screen = await render(<DrawingsScreen />);
  await fireEvent.press(screen.getByText("Price level"));
  const [level] = shown() as ReactElement[] as ReactElement<HorizontalLineProps>[];
  expect(level.props.value).toBeUndefined();
  // Zero is a price too: the level is placed, and waits no longer.
  await act(async () => level.props.onChange!(0));
  for (const label of ["Rectangle", "Measure"]) {
    await fireEvent.press(screen.getByText(label));
    await act(async () => shown().at(-1)!.props.onChange!(ends));
  }
  expect(shown().map(({ type }) => type)).toEqual(["HorizontalLine", "Rectangle", "Measure"]);
  expect(shown()[0].props).toMatchObject({ value: 0 });
  expect(shown()[2].props).toMatchObject(ends);
});

it("recolors, locks and deletes the drawing that was tapped", async () => {
  const screen = await render(<DrawingsScreen />);
  for (const label of ["Trend line", "Rectangle"]) {
    await fireEvent.press(screen.getByText(label));
    await act(async () => shown().at(-1)!.props.onChange!(ends));
  }
  expect(screen.queryByText("Lock")).toBeNull();
  await act(async () => shown()[0].props.onPress!());
  expect(shown().map(({ props }) => props.selected)).toEqual([true, false]);

  await fireEvent.press(screen.getByLabelText("Green"));
  await fireEvent.press(screen.getByText("Lock"));
  expect(shown()[0].props).toMatchObject({ color: "#22c55e", ...ends });
  expect(shown().map(({ props }) => props.onChange !== undefined)).toEqual([false, true]);
  await fireEvent.press(screen.getByText("Lock"));
  expect(shown()[0].props.onChange).toBeDefined();

  await act(async () => shown()[0].props.onDeselect!());
  expect(screen.queryByText("Delete")).toBeNull();
  await act(async () => shown()[0].props.onPress!());
  await fireEvent.press(screen.getByText("Delete"));
  expect(shown().map(({ type }) => type)).toEqual(["Rectangle"]);
  expect(screen.queryByText("Delete")).toBeNull();
});

it("turns snapping off and on for all drawings", async () => {
  const screen = await render(<DrawingsScreen />);
  await fireEvent.press(screen.getByText("Trend line"));
  expect(shown()[0].props.snap).toBe(true);
  await act(async () => shown()[0].props.onChange!(ends));
  await fireEvent.press(screen.getByText("Price level"));
  await fireEvent.press(screen.getByText("Snap"));
  expect(shown().map(({ props }) => props.snap)).toEqual([false, false]);
});
