import { render } from "@testing-library/react-native";
import { StyleSheet, View, type ViewStyle } from "react-native";
import { useSharedValue } from "react-native-reanimated";

import { LiveChart } from "../src/components/LiveChart";
import { LiveChartSeries } from "../src/components/LiveChartSeries";
import type { LiveChartPoint, SeriesConfig } from "../src/types";
import { getAllByHostType } from "./rntl14";

type Size = { minHeight?: number; style?: ViewStyle };

function Single(props: Size) {
  const data = useSharedValue<LiveChartPoint[]>([]);
  const value = useSharedValue(0);
  return <LiveChart data={data} value={value} accessibilityLabel="chart" {...props} />;
}

function Series(props: Size) {
  const series = useSharedValue<SeriesConfig[]>([]);
  return <LiveChartSeries series={series} accessibilityLabel="chart" {...props} />;
}

describe.each([["LiveChart", Single], ["LiveChartSeries", Series]])("%s minHeight", (_, Chart) => {
  const container = async (props: Size) => {
    const screen = await render(<Chart {...props} />);
    const view = getAllByHostType(screen, View).find(
      (v) => v.props.accessibilityLabel === "chart",
    )!;
    return StyleSheet.flatten(view.props.style);
  };

  it("holds the whole chart open, below what style asks for", async () => {
    expect(await container({ minHeight: 180 })).toMatchObject({ flex: 1, minHeight: 180 });
    expect(await container({ minHeight: 180, style: { minHeight: 90 } })).toMatchObject({
      minHeight: 90,
    });
    expect((await container({})).minHeight).toBeUndefined();
  });
});
