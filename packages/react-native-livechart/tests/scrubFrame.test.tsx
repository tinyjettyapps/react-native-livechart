import { act, render } from "@testing-library/react-native";
import { matchFont } from "@shopify/react-native-skia";
import { makeMutable, type SharedValue } from "react-native-reanimated";
import { LiveChart } from "../src/components/LiveChart";
import { MultiSeriesTooltipStack } from "../src/components/MultiSeriesTooltipStack";
import type { ChartEngineLayout } from "../src/core/useLiveChartEngine";
import { DEFAULT_PADDING } from "../src/draw/line";
import { computeCandleTooltipLayout } from "../src/hooks/crosshairShared";
import type { useCrosshair } from "../src/hooks/useCrosshair";
import { makeLabelWidthCache } from "../src/lib/measureFontTextWidth";
import { resolveTheme } from "../src/theme";
import type { LiveChartProps, Marker } from "../src/types";
import { inOneFrame, installMapperRegistry, mapperRunsDuring, runMapperPass } from "./support/mapperRuns";

// What a finger that moves over a chart makes it work out, on Reanimated's real mappers.
let mockEngine: ChartEngineLayout;
let mockCrosshair: ReturnType<typeof useCrosshair>;
jest.mock("../src/hooks/useCrosshair", () => {
  const actual = jest.requireActual("../src/hooks/useCrosshair");
  return {
    ...actual,
    useCrosshair: (...args: unknown[]) => {
      mockEngine = args[0] as ChartEngineLayout;
      return (mockCrosshair = actual.useCrosshair(...args));
    },
  };
});
jest.mock("react-native-worklets", () => ({
  ...jest.requireActual("react-native-worklets"),
  scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
}));
installMapperRegistry();

const NOW = 2030;
const points = [2000, 2010, 2020, 2030].map((time) => ({ time, value: time }));
const candles: Partial<LiveChartProps> = {
  mode: "candle",
  candles: makeMutable(points.map(({ time }) => ({ time, open: 2010, high: 2030, low: 2005, close: 2020 }))),
  candleWidth: 10,
};

interface TextProps { x: SharedValue<number>; y: SharedValue<number>; text: SharedValue<string>; color: string }

/** A chart of the last 20 seconds with a finger on it. */
async function hold(props: Partial<LiveChartProps> = {}) {
  await render(
    <LiveChart
      data={makeMutable(points)} value={makeMutable(2030)} nowOverride={NOW} pulse={false}
      insets={{ left: 0, right: 0, top: 0, bottom: 20 }} {...props}
    />,
  );
  await act(async () => {
    mockEngine.canvasWidth.set(400);
    mockEngine.canvasHeight.set(300);
    mockEngine.displayMin.set(2000);
    mockEngine.displayMax.set(2040);
    mockEngine.displayWindow.set(20);
    mockEngine.timestamp.set(NOW);
    runMapperPass(60);
  });
  const { handlers } = mockCrosshair.gesture as unknown as { handlers: Record<string, (e: object) => void> };
  await act(async () => handlers.onStart({ x: 100, y: 80 }));
  runMapperPass(60);
  return (x: number) => inOneFrame(() => handlers.onUpdate({ x, y: 80 }));
}
const moved = (move: (x: number) => void, x: number) => mapperRunsDuring(() => {
  move(x);
  runMapperPass(3);
});

describe("a finger that moves", () => {
  it.each<[string, Partial<LiveChartProps>]>([
    ["a line", {}],
    ["candles", candles],
    ["candles with a free crosshair", { ...candles, scrub: { freeCrosshair: true } }],
    ["candles that dim around the held one", { ...candles, scrub: { dimTarget: "otherCandles" } }],
  ])("moves the crosshair and its label in one frame over %s", async (_, props) => {
    const move = await hold(props);
    const gap = mockCrosshair.tooltipLayout.get().x - 100;
    for (const x of [110, 130, 170]) {
      move(x);
      expect(mockCrosshair.scrubX.get()).toBe(x);
      expect(mockCrosshair.tooltipLayout.get().x - x).toBeCloseTo(gap);
      // Nothing is left over for a second picture of the same position.
      expect(mapperRunsDuring(() => runMapperPass(1))).toBe(0);
    }
  });

  it("moves the order ticket's badges in the same frame as its line", async () => {
    const move = await hold({ ...candles, scrubAction: { timeBadge: true } });
    const { handlers } = mockCrosshair.tapGesture as unknown as { handlers: Record<string, (e: object, ok: boolean) => void> };
    await act(async () => handlers.onEnd({ x: 100, y: 80 }, true));
    runMapperPass(5);
    const badge = mockCrosshair.timeBadge!;
    const gap = badge.get().x - 100;
    move(170);
    expect(mockCrosshair.lockX!.get()).toBe(170);
    expect(badge.get().x - 170).toBeCloseTo(gap);
    expect(mapperRunsDuring(() => runMapperPass(1))).toBe(0);
  });

  it.each<[string, Partial<LiveChartProps>, number]>([
    ["a line", {}, 10],
    ["candles", candles, 11],
    ["candles with a free crosshair", { ...candles, scrub: { freeCrosshair: true } }, 15],
    ["candles with onScrub", { ...candles, onScrub: () => {} }, 12],
  ])("works out only the crosshair over %s", async (_, props, most) => {
    const move = await hold(props);
    expect(moved(move, 110)).toBeLessThanOrEqual(most);
  });

  it("runs the marker readout only where it is on", async () => {
    const markers = makeMutable<Marker[]>([]);
    const without = moved(await hold({ markers }), 110);
    expect(moved(await hold({ markers, scrub: { markers: true } }), 110)).toBe(without + 1);
  });
});

it("runs nothing for the clock on a chart that can't be scrubbed", async () => {
  const tick = () => mapperRunsDuring(() => mockEngine.timestamp.set(mockEngine.timestamp.get() + 0.1));
  await hold({ scrub: true });
  const on = tick();
  await hold({ scrub: false });
  expect(tick()).toBeLessThan(on);
});

it("measures a candle's prices once while the finger crosses it", () => {
  const measureText = jest.fn((s: string) => ({ x: 0, y: 0, width: s.length * 7, height: 12 }));
  const font = { getSize: () => 12, measureText, getMetrics: () => ({ ascent: -9.6, descent: 2.4, leading: 0 }) } as never;
  const widths = makeLabelWidthCache();
  const at = (x: number, cache?: typeof widths) => computeCandleTooltipLayout(
    true, x, { open: 1, high: 2, low: 3, close: 4 }, 2000 + x, DEFAULT_PADDING, 400,
    String, (t) => `t${t}`, font, 0, null, null, [], cache,
  );
  at(100, widths);
  expect(measureText).toHaveBeenCalledTimes(5);
  measureText.mockClear();
  const kept = at(101, widths);
  expect(measureText.mock.calls).toEqual([["t2101"]]);
  expect(kept).toEqual(at(101));
});

it("draws a gap's label and time in the candle tooltip, and nothing in the lines left over", async () => {
  const palette = resolveTheme("#3b82f6", "dark");
  const layout = makeMutable(computeCandleTooltipLayout(
    true, 100, null, 2000, DEFAULT_PADDING, 400, String, (t) => `t${t}`, matchFont({ fontSize: 12 }), 7,
    { from: 1990, to: 2010, kind: "no-trades", label: "Closed" },
  ));
  const view = await render(<MultiSeriesTooltipStack tooltipLayout={layout} font={matchFont({ fontSize: 12 })} palette={palette} />);
  const texts = (view.toJSON() as unknown as { children: { props: TextProps }[] }).children.map(({ props }) => props);
  const lines = layout.get().stackedLines!;
  const drawn = texts.filter(({ text }) => text.get() !== "");
  expect(drawn.map(({ text, x, y, color }) => [text.get(), x.get(), y.get(), color])).toEqual([
    ["Closed", lines[0].textX, lines[0].baselineY, palette.tooltipText],
    ["t2000", lines[1].textX, lines[1].baselineY, palette.gridLabel],
  ]);
  for (const { text, x } of texts) if (text.get() === "") expect(x.get()).toBe(-400);
});
