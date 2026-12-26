import { render } from "@testing-library/react-native";
import React from "react";
import { View } from "react-native";
import { useSharedValue } from "react-native-reanimated";
import type { MultiEngineState } from "../../src/core/useLiveChartEngine";
import { matchFont } from "@shopify/react-native-skia";
import { MultiSeriesDots } from "../../src/components/MultiSeriesDots";
import { MultiSeriesValueLabels } from "../../src/components/MultiSeriesValueLabels";
import { getAllByHostType } from "../rntl14";

describe("MultiSeriesDots", () => {
  it("renders dot slots for the engine", async () => {
    function Fixture() {
      const series = useSharedValue([
        {
          id: "a",
          data: [
            { time: 1_700_000_000, value: 10 },
            { time: 1_700_000_030, value: 15 },
          ],
          value: 15,
          color: "#3b82f6",
        },
      ]);
      const displaySeriesValues = useSharedValue([15]);
      const seriesOpacities = useSharedValue([1]);
      const engine = {
        data: useSharedValue([]),
        value: useSharedValue(0),
        displayValue: useSharedValue(0),
        displayWindow: useSharedValue(30),
        timestamp: useSharedValue(0),
        series,
        displaySeriesValues,
        seriesOpacities,
        canvasWidth: useSharedValue(400),
        canvasHeight: useSharedValue(300),
        displayMin: useSharedValue(0),
        displayMax: useSharedValue(20),
      } as unknown as MultiEngineState;
      const padding = { top: 12, right: 44, bottom: 28, left: 12 };
      return (
        <MultiSeriesDots
          engine={engine}
          padding={padding}
          colors={["#3b82f6"]}
          radius={3.5}
          ring={{ color: undefined, width: 2.5 }}
          glow={{ color: undefined, radius: 7, blur: 5, opacity: 0.18 }}
          ringColor="#ffffff"
          color={undefined}
          pulse={null}
          seriesCount={1}
        />
      );
    }
    await render(<Fixture />);
  });

  it("centers dot Y when value range is zero", async () => {
    function Fixture() {
      const series = useSharedValue([
        {
          id: "a",
          data: [{ time: 1_700_000_000, value: 10 }],
          value: 10,
          color: "#3b82f6",
        },
      ]);
      const displaySeriesValues = useSharedValue([10]);
      const seriesOpacities = useSharedValue([1]);
      const engine = {
        data: useSharedValue([]),
        value: useSharedValue(0),
        displayValue: useSharedValue(0),
        displayWindow: useSharedValue(30),
        timestamp: useSharedValue(0),
        series,
        displaySeriesValues,
        seriesOpacities,
        canvasWidth: useSharedValue(400),
        canvasHeight: useSharedValue(300),
        displayMin: useSharedValue(10),
        displayMax: useSharedValue(10),
      } as unknown as MultiEngineState;
      const padding = { top: 12, right: 44, bottom: 28, left: 12 };
      return (
        <MultiSeriesDots
          engine={engine}
          padding={padding}
          colors={["#3b82f6"]}
          radius={3.5}
          ring={{ color: undefined, width: 2.5 }}
          ringColor="#ffffff"
          color={undefined}
          pulse={null}
          seriesCount={1}
        />
      );
    }
    await render(<Fixture />);
  });

  it("treats missing opacity slot as zero", async () => {
    function Fixture() {
      const series = useSharedValue([
        {
          id: "a",
          data: [{ time: 1_700_000_000, value: 10 }],
          value: 10,
          color: "#3b82f6",
        },
      ]);
      const displaySeriesValues = useSharedValue([10]);
      const seriesOpacities = useSharedValue([undefined as unknown as number]);
      const engine = {
        data: useSharedValue([]),
        value: useSharedValue(0),
        displayValue: useSharedValue(0),
        displayWindow: useSharedValue(30),
        timestamp: useSharedValue(0),
        series,
        displaySeriesValues,
        seriesOpacities,
        canvasWidth: useSharedValue(400),
        canvasHeight: useSharedValue(300),
        displayMin: useSharedValue(0),
        displayMax: useSharedValue(20),
      } as unknown as MultiEngineState;
      const padding = { top: 12, right: 44, bottom: 28, left: 12 };
      return (
        <MultiSeriesDots
          engine={engine}
          padding={padding}
          colors={["#3b82f6"]}
          radius={3.5}
          ring={{ color: undefined, width: 2.5 }}
          ringColor="#ffffff"
          color={undefined}
          pulse={null}
          seriesCount={1}
        />
      );
    }
    await render(<Fixture />);
  });

  it("takes a series out of view together with its name", async () => {
    const padding = { top: 12, right: 44, bottom: 28, left: 12 };
    function Fixture({ value }: { value: number }) {
      const engine = {
        displayWindow: useSharedValue(30),
        timestamp: useSharedValue(1_700_000_000),
        series: useSharedValue([
          { id: "a", data: [{ time: 1_700_000_000, value }], value, color: "#3b82f6" },
        ]),
        displaySeriesValues: useSharedValue([value]),
        seriesOpacities: useSharedValue([1]),
        canvasWidth: useSharedValue(400),
        canvasHeight: useSharedValue(300),
        displayMin: useSharedValue(0),
        displayMax: useSharedValue(20),
      } as unknown as MultiEngineState;
      const shared = { engine, padding, colors: ["#3b82f6"], seriesCount: 1 };
      return (
        <>
          <MultiSeriesDots
            {...shared}
            radius={3.5}
            ring={null}
            ringColor="#ffffff"
            color={undefined}
            pulse={null}
          />
          <MultiSeriesValueLabels {...shared} font={matchFont({ fontSize: 12 })} dotRadius={3.5} />
        </>
      );
    }
    const ys = async (value: number) => {
      const screen = await render(<Fixture value={value} />);
      const views = getAllByHostType(screen, View).map((view) => view.props);
      const dot = views.find((props) => props.cy)?.cy.value;
      const label = views.find((props) => props.text)?.y.value;
      await screen.unmount();
      return [dot, label];
    };
    const [dot, label] = await ys(10);
    expect(dot).toBe(142);
    // The name keeps its place next to the dot, so it leaves with it.
    expect(await ys(30)).toEqual([-100, label - dot - 100]);
    expect(await ys(-10)).toEqual([400, label - dot + 400]);
  });
});
