import { fireEvent, render } from "@testing-library/react-native";
import type { ReactNode } from "react";
import PriceScaleScreen from "../../app/demo/price-scale";

jest.mock("../../demo-lib/DemoScreen", () => ({
  DemoScreen: ({ chart, children }: { chart: ReactNode; children: ReactNode }) => <>{chart}{children}</>,
}));
jest.mock("react-native-livechart", () => {
  const { View } = require("react-native");
  const Chart = (props: object) => <View {...props} testID="chart" />;
  return { LiveChart: Chart, LiveChartSeries: Chart };
});

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it("offers both starts for a comparison in percent, on a chart that scrolls and zooms", async () => {
  const screen = await render(<PriceScaleScreen />);
  const props = () => screen.getByTestId("chart").props;
  await fireEvent.press(screen.getByText("Percent"));
  expect(props().priceScale).toBe("percentage");
  expect(screen.queryByText("First on screen")).toBeNull();

  await fireEvent.press(screen.getByText("Compare"));
  expect(props()).toMatchObject({ priceScale: { mode: "percentage", base: "visible" }, timeScroll: true, zoom: true });
  await fireEvent.press(screen.getByText("First point"));
  expect(props().priceScale).toBe("percentage");
  await fireEvent.press(screen.getByText("Index 100"));
  await fireEvent.press(screen.getByText("First on screen"));
  expect(props().priceScale).toEqual({ mode: "indexedTo100", base: "visible" });

  await fireEvent.press(screen.getByText("Log"));
  expect(screen.queryByText("First on screen")).toBeNull();
});
