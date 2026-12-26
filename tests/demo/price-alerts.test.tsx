import { act, fireEvent, render } from "@testing-library/react-native";
import type { ReactNode } from "react";
import type { ReferenceLine } from "react-native-livechart";
import PriceAlertsScreen from "../../app/demo/price-alerts";

jest.mock("../../demo-lib/DemoScreen", () => ({
  DemoScreen: ({ chart, children }: { chart: ReactNode; children: ReactNode }) => <>{chart}{children}</>,
}));
const mockChart = jest.fn();
jest.mock("react-native-livechart", () => ({
  LiveChart: (props: object) => {
    mockChart(props);
    return null;
  },
}));

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const lines = (): ReferenceLine[] => mockChart.mock.lastCall[0].referenceLines;

it("adds alerts around the price, logs their crossings and removes them", async () => {
  const screen = await render(<PriceAlertsScreen />);
  // Not left out: the chart then has its drag gesture before the first line comes.
  expect(lines()).toEqual([]);
  await fireEvent.press(screen.getByText("Add alert"));
  await fireEvent.press(screen.getByText("Add alert"));
  const price = mockChart.mock.lastCall[0].value.get();
  expect(lines()[0].value).toBeGreaterThan(price);
  expect(lines()[1].value).toBeLessThan(price);

  await act(async () => lines()[0].onCommit!(123.45));
  expect(lines()[0]).toMatchObject({ value: 123.45, draggable: true });

  await act(async () => lines()[0].onCross!({ value: 123.45, price: 124, direction: "up" }));
  await act(async () => lines()[1].onCross!({ value: 99, price: 98.5, direction: "down" }));
  expect(screen.getAllByText(/now/).map(({ props }) => props.children)).toEqual([
    "Fell below 99.00, now 98.50",
    "Rose above 123.45, now 124.00",
  ]);

  await fireEvent.press(screen.getByText("Remove 123.45"));
  expect(lines()).toHaveLength(1);
  expect(screen.queryByText("Remove 123.45")).toBeNull();
});
