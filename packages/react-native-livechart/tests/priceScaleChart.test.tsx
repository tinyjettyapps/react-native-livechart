import { act, render } from "@testing-library/react-native";
import React from "react";
import { makeMutable, type SharedValue } from "react-native-reanimated";

import { LiveChart } from "../src/components/LiveChart";
import { LiveChartSeries } from "../src/components/LiveChartSeries";
import type { ChartEngineLayout } from "../src/core/useLiveChartEngine";
import type { YAxisEntry } from "../src/draw/grid";
import type { LiveChartProps, PriceScaleMode, SeriesConfig } from "../src/types";
import { installMapperRegistry, mapperRunsDuring, runMapperPass } from "./support/mapperRuns";

let mockEngine: ChartEngineLayout;
let mockDrawnSeries: SharedValue<SeriesConfig[]>;
let mockEntries: SharedValue<YAxisEntry[]>;
jest.mock("../src/components/YAxisOverlay", () => ({
  YAxisOverlay: (props: { engine: typeof mockEngine; entries: typeof mockEntries }) => {
    mockEngine = props.engine;
    mockEntries = props.entries;
    return null;
  },
}));
jest.mock("../src/core/useLiveChartSeriesEngine", () => {
  const actual = jest.requireActual("../src/core/useLiveChartSeriesEngine");
  return {
    ...actual,
    useLiveChartSeriesEngine: (config: { series: typeof mockDrawnSeries }) => {
      mockDrawnSeries = config.series;
      return actual.useLiveChartSeriesEngine(config);
    },
  };
});
installMapperRegistry();

const labels = () =>
  mockEntries.get().slice().sort((a, b) => b.y - a.y).map((entry) => entry.label);

async function settle(min: number, max: number) {
  await act(async () => {
    mockEngine.canvasWidth.set(400);
    mockEngine.canvasHeight.set(300);
    mockEngine.displayMin.set(min);
    mockEngine.displayMax.set(max);
    runMapperPass(100);
  });
}

const points = [
  { time: 990, value: 200 },
  { time: 1000, value: 210 },
];

describe("LiveChart", () => {
  const data = makeMutable(points);
  const value = makeMutable(210);
  const chart = (props: Partial<LiveChartProps>) => (
    <LiveChart data={data} value={value} nowOverride={1000} {...props} />
  );

  it("labels the axis in percent of the first point, or of `base`", async () => {
    const view = await render(chart({ priceScale: "percentage" }));
    await settle(180, 220);
    expect(labels()).toEqual(["-8%", "-4%", "0%", "+4%", "+8%"]);

    await view.rerender(chart({ priceScale: { mode: "percentage", base: 220 } }));
    await settle(180, 220);
    expect(labels()).toContain("-12%");
    expect(labels()).not.toContain("+4%");

    await view.rerender(chart({ priceScale: { mode: "indexedTo100", format: (v) => `#${v}` } }));
    await settle(180, 220);
    expect(labels()).toContain("#100");

    await view.rerender(chart({}));
    await settle(180, 220);
    expect(labels()).toContain("200.0");
  });

  it("uses the first candle's open", async () => {
    const candle = { time: 990, open: 100, high: 120, low: 90, close: 110 };
    await render(
      chart({ priceScale: "percentage", mode: "candle", candles: makeMutable([candle]), candleWidth: 5 }),
    );
    await settle(90, 130);
    expect(labels()).toContain("+10%");
  });

  it("follows a reference point that changes", async () => {
    const own = makeMutable(points);
    await render(chart({ data: own, priceScale: "percentage" }));
    await settle(180, 220);
    await act(async () => {
      own.set([{ time: 995, value: 180 }, points[1]]);
      runMapperPass(100);
    });
    expect(labels()).toContain("+20%");
  });

  it("spaces a log axis by ratio", async () => {
    await render(chart({ priceScale: "logarithmic" }));
    expect(mockEngine.isLog).toBe(true);
    await settle(9, 1100);
    expect(labels()).toEqual(["10.00", "20.00", "50.00", "100.0", "200.0", "500.0", "1.00K"]);
  });
});

describe("LiveChartSeries", () => {
  const source = [
    { id: "btc", value: 110_000, data: [{ time: 990, value: 100_000 }, { time: 1000, value: 110_000 }] },
    { id: "sol", value: 90, base: 100, data: [{ time: 990, value: 95 }, { time: 1000, value: 90 }] },
  ];
  const chart = (series: SharedValue<SeriesConfig[]>, priceScale?: PriceScaleMode) => (
    <LiveChartSeries series={series} nowOverride={1000} priceScale={priceScale} />
  );

  it("draws each series from its own reference and follows edits in place", async () => {
    const series = makeMutable<SeriesConfig[]>(source);
    const view = await render(chart(series, "percentage"));
    await settle(-12, 12);
    const drawn = () => mockDrawnSeries.get().map((item) => item.data[1].value);
    expect(drawn()).toEqual([10, -10]);
    expect(labels()).toContain("+4%");

    await act(async () => {
      series.modify((items) => {
        "worklet";
        items[0].data = [items[0].data[0], { time: 1000, value: 120_000 }];
        return items;
      });
      runMapperPass(1);
    });
    expect(drawn()[0]).toBe(20);

    await view.rerender(chart(series));
    await act(async () => runMapperPass(5));
    expect(drawn()).toEqual([120_000, 90]);
  });

  it("does nothing on a price axis", async () => {
    const series = makeMutable<SeriesConfig[]>(source);
    const tick = () => mapperRunsDuring(() => series.set(source.slice()));
    const plain = await render(chart(series));
    const linear = tick();
    await plain.unmount();
    await render(chart(series, "percentage"));
    expect(tick()).toBeGreaterThan(linear);
  });
});
