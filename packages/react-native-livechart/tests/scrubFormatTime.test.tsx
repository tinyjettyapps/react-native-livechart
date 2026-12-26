import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import { makeMutable, type SharedValue } from "react-native-reanimated";
import { LiveChart } from "../src/components/LiveChart";
import { LiveChartSeries } from "../src/components/LiveChartSeries";
import type { TimeBadgeLayout } from "../src/hooks/crosshairShared";
import type { useCrosshair } from "../src/hooks/useCrosshair";
import type { useCrosshairSeries } from "../src/hooks/useCrosshairSeries";
import type { ChartEngineLayout } from "../src/core/useLiveChartEngine";
import type { LiveChartProps, LiveChartSeriesProps, SeriesConfig, TooltipRenderProps } from "../src/types";
import { installMapperRegistry, runMapperPass } from "./support/mapperRuns";

// Whole charts on Reanimated's real mappers: every place that shows the scrubbed time.
let mockEngine: ChartEngineLayout & {
  currentTime?: SharedValue<number>;
  series?: SharedValue<SeriesConfig[]>;
};
let mockSingle: ReturnType<typeof useCrosshair>;
let mockSeries: ReturnType<typeof useCrosshairSeries>;
let mockPill: SharedValue<TimeBadgeLayout> | undefined;
function mockCapture(path: string, name: string, keep: (result: never, args: never[]) => void) {
  const actual = jest.requireActual(path);
  return {
    ...actual,
    [name]: (...args: never[]) => {
      const result = actual[name](...args);
      keep(result as never, args);
      return result;
    },
  };
}
jest.mock("../src/hooks/useCrosshair", () =>
  mockCapture("../src/hooks/useCrosshair", "useCrosshair", (crosshair, [engine]) => {
    mockSingle = crosshair;
    mockEngine = engine;
  }),
);
jest.mock("../src/hooks/useCrosshairSeries", () =>
  mockCapture("../src/hooks/useCrosshairSeries", "useCrosshairSeries", (crosshair, [engine]) => {
    mockSeries = crosshair;
    mockEngine = engine;
  }),
);
jest.mock("../src/components/ScrubActionOverlay", () => ({
  ScrubActionOverlay: ({ timeBadge }: { timeBadge: SharedValue<TimeBadgeLayout> }) => {
    mockPill = timeBadge;
    return null;
  },
}));
installMapperRegistry();

const NOW = 2030;
const NIGHT = [{ from: 1000, to: 2000 }];
const formatter = (name: string) => (time: number) => {
  "worklet";
  return `${name} ${Math.round(time)}`;
};
const axis = formatter("axis");
const full = formatter("full");
const pill = formatter("pill");
const points = [2000, 2010, 2020, 2030].map((time) => ({ time, value: time }));

async function settle(now = NOW) {
  await act(async () => {
    mockEngine.canvasWidth.set(400);
    mockEngine.canvasHeight.set(300);
    mockEngine.displayMin.set(2000);
    mockEngine.displayMax.set(2040);
    mockEngine.displayWindow.set(20);
    mockEngine.timestamp.set(now);
    mockEngine.currentTime?.set(now);
    runMapperPass(20);
  });
}
const touch = (name: "onStart" | "onEnd", gesture: unknown, x: number) =>
  act(async () => {
    const { handlers } = gesture as { handlers: Record<string, (e: object, ok: boolean) => void> };
    handlers[name]({ x, y: 80 }, true);
    runMapperPass(3);
  });

/** Holds a finger in the middle of a chart that shows its last 20 seconds. */
async function scrub(props: Partial<LiveChartProps>, name: "onStart" | "onEnd" = "onStart") {
  mockPill = undefined;
  let tooltip!: TooltipRenderProps;
  await render(
    <LiveChart
      data={makeMutable(points)} value={makeMutable(2030)} nowOverride={NOW} pulse={false}
      insets={{ left: 0, right: 0, top: 0, bottom: 20 }} formatTime={axis}
      renderTooltip={(context) => { tooltip = context; return null; }}
      {...props}
    />,
  );
  // An open-hours chart counts its own time, without the night.
  await settle(props.closedHours ? NOW - 1000 : NOW);
  await touch(name, name === "onEnd" ? mockSingle.tapGesture : mockSingle.gesture, 200);
  return { tooltip: tooltip?.timeStr.get(), pill: (mockPill as SharedValue<TimeBadgeLayout> | undefined)?.get().timeText };
}

describe("scrub.formatTime", () => {
  it("formats the tooltip and the free crosshair, and leaves the axis alone", async () => {
    expect(await scrub({ scrub: { freeCrosshair: true, formatTime: full } }))
      .toEqual({ tooltip: "full 2020", pill: "full 2020" });
    expect(mockSingle.tooltipLayout.get().timeStr).toBe("full 2020");
  });

  it("falls back to the chart's formatTime", async () => {
    expect(await scrub({ scrub: { freeCrosshair: true } }))
      .toEqual({ tooltip: "axis 2020", pill: "axis 2020" });
  });

  it("gives way to freeCrosshair.formatTime in the time pill only", async () => {
    expect(await scrub({ scrub: { freeCrosshair: { formatTime: pill }, formatTime: full } }))
      .toEqual({ tooltip: "full 2020", pill: "pill 2020" });
  });

  it("formats the candle tooltip's time row", async () => {
    const candles = makeMutable(points.map(({ time }) => ({ time, open: 1, high: 3, low: 0, close: 2 })));
    await scrub({ mode: "candle", candles, candleWidth: 10, scrub: { formatTime: full } });
    expect(mockSingle.tooltipLayout.get().stackedLines?.at(-1)?.text).toBe("full 2020");
  });

  it("formats the time badge of scrubAction", async () => {
    await scrub({ scrub: { formatTime: full }, scrubAction: { timeBadge: true } }, "onEnd");
    expect(mockSingle.timeBadge!.get().timeText).toBe("full 2020");
  });

  it("gets real times on a chart that leaves out closed hours", async () => {
    const closedHours = NIGHT;
    expect(await scrub({ closedHours, scrub: { freeCrosshair: true, formatTime: full } }))
      .toEqual({ tooltip: "full 2020", pill: "full 2020" });
    expect(await scrub({ closedHours, scrub: { freeCrosshair: { formatTime: pill }, formatTime: full } }))
      .toEqual({ tooltip: "full 2020", pill: "pill 2020" });
  });

  it("keeps a custom tooltip too wide for either side of the crosshair on the canvas", async () => {
    await scrub({ renderTooltip: () => <Text testID="tip">full 2020</Text> });
    const box = screen.getByTestId("tip").parent!;
    await fireEvent(box, "layout", { nativeEvent: { layout: { x: 0, y: 0, width: 250, height: 40 } } });
    await act(async () => runMapperPass(3));
    expect(box.props.jestAnimatedStyle.value.transform[0]).toEqual({ translateX: 4 });
  });

  it.each<[string, LiveChartSeriesProps["scrub"]]>([
    ["full 2020 – full 2030", { seriesTooltip: true, formatTime: full }],
    ["axis 2020 – axis 2030", { seriesTooltip: true }],
    ["today", { seriesTooltip: true, formatTime: () => { "worklet"; return "today"; } }],
    // Both ends are wider than the 400 px plot.
    ["Friday 17 December 2026 at 2020", { seriesTooltip: true, formatTime: formatter("Friday 17 December 2026 at") }],
    ["2020 to 2030", { seriesTooltip: { formatTimeRange: (a, b) => `${Math.round(a)} to ${Math.round(b)}` }, formatTime: full }],
  ])("shows %s in the multi-series tooltip", async (text, scrubConfig) => {
    const all: SeriesConfig[] = [{ id: "a", color: "#fff", value: 2030, data: points }];
    await render(
      <LiveChartSeries
        series={makeMutable(all)} nowOverride={NOW} formatTime={axis} scrub={scrubConfig}
        insets={{ left: 0, right: 0, top: 0, bottom: 20 }}
      />,
    );
    await settle();
    // A frame hands the series to the engine; none runs here.
    await act(async () => mockEngine.series!.set(all));
    await touch("onStart", mockSeries.gesture, 200);
    expect(mockSeries.tooltipLayout.get().perSeries?.timePill?.text).toBe(text);
  });
});
