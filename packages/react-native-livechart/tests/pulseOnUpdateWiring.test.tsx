import { render } from "@testing-library/react-native";
import React from "react";
import { useSharedValue } from "react-native-reanimated";
import * as dotOverlays from "../src/components/DotOverlay";
import { LiveChart } from "../src/components/LiveChart";
import { LiveChartSeries } from "../src/components/LiveChartSeries";
import * as multiDots from "../src/components/MultiSeriesDots";
import * as engineHooks from "../src/core/useLiveChartEngine";
import type { CandlePoint, LiveChartProps, SeriesConfig } from "../src/types";

const inputs: Record<string, unknown> = {};

function Harness(props: Partial<LiveChartProps>) {
  const data = useSharedValue([{ time: 1700000000, value: 50 }]);
  const value = useSharedValue(50);
  const liveCandle = useSharedValue<CandlePoint | null>(null);
  Object.assign(inputs, { data, value, liveCandle });
  return (
    <LiveChart data={data} value={value} liveCandle={liveCandle} {...props} />
  );
}

it.each<[string, Partial<LiveChartProps>, string[]]>([
  ["a line", {}, ["value"]],
  ["a candle chart", { mode: "candle" }, ["value", "liveCandle"]],
  ["a recorded-tip line", { windowBuffer: 0.1 }, ["value", "data"]],
])("hands the live dot the raw inputs of %s", async (_, props, watched) => {
  const spy = jest.spyOn(dotOverlays, "DotOverlay");
  await render(<Harness pulse={{ mode: "onUpdate" }} {...props} />);
  const reading = spy.mock.calls.at(-1)![0].reading!;
  const { value, points, liveCandle } = reading;
  expect([value, points, liveCandle].filter(Boolean)).toEqual(
    watched.map((name) => inputs[name]),
  );
  spy.mockRestore();
});

it.each<[string, LiveChartProps["pulse"], boolean]>([
  ["a continuous pulse", { mode: "continuous" }, true],
  ["the default pulse", true, false],
  ["an onUpdate pulse", { mode: "onUpdate" }, false],
  ["no pulse", false, false],
])("decides whether %s keeps the engine awake", async (_, pulse, awake) => {
  const spy = jest.spyOn(engineHooks, "useLiveChartEngine");
  await render(<Harness pulse={pulse} autoSleep transitions={false} />);
  expect(spy.mock.calls.at(-1)![0].keepAwake!.get()).toBe(awake);
  spy.mockRestore();
});

it("hands the series dots the app's own series", async () => {
  const spy = jest.spyOn(multiDots, "MultiSeriesDots");
  let live: unknown;
  function SeriesHarness() {
    const series = useSharedValue<SeriesConfig[]>([
      { id: "a", color: "#000", value: 1, data: [{ time: 1, value: 1 }] },
    ]);
    live = series;
    return (
      <LiveChartSeries series={series} dot={{ pulse: { mode: "onUpdate" } }} />
    );
  }
  await render(<SeriesHarness />);
  expect(spy.mock.calls.at(-1)![0].series).toBe(live);
  spy.mockRestore();
});
