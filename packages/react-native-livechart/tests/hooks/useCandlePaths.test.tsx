import { renderHook } from "@testing-library/react-native";
import { useSharedValue } from "react-native-reanimated";

import { CANDLE_METRICS_DEFAULTS } from "../../src/constants";
import type { SingleEngineState } from "../../src/core/useLiveChartEngine";
import { buildCandleGeometry } from "../../src/draw/candle";
import type { ChartPadding } from "../../src/draw/line";
import { buildVolumeGeometry } from "../../src/draw/volume";
import { useCandlePaths, useVolumePaths } from "../../src/hooks/useCandlePaths";
import { useSingleChartReverseMorphInputs } from "../../src/hooks/useReverseMorphEngineInputs";
import type { CandlePoint, LiveChartPoint } from "../../src/types";
import { installMapperRegistry } from "../support/mapperRuns";

/** Drawing calls made since the last `drawnBy()` reset. */
let mockDrawn = 0;

jest.mock("../../src/hooks/usePathBuilder", () => ({
  usePathBuilder: () => {
    const { useSharedValue } = jest.requireActual("react-native-reanimated");
    let shapes: string[] = [];
    const add = (shape: string) => {
      mockDrawn++;
      shapes.push(shape);
    };
    return useSharedValue({
      moveTo: (x: number, y: number) => add(`M${x},${y}`),
      lineTo: (x: number, y: number) => add(`L${x},${y}`),
      addRect: (r: { x: number; y: number; width: number; height: number }) =>
        add(`R${r.x},${r.y},${r.width},${r.height}`),
      addPath: (path: string[]) => {
        shapes = [...shapes, ...path];
      },
      detach: () => {
        const path = shapes;
        shapes = [];
        return path;
      },
    });
  },
}));

const PADDING: ChartPadding = { top: 10, right: 50, bottom: 30, left: 0 };
const WIDTH = 60;
const COUNT = 80;
const NOW = COUNT * WIDTH + 30;
const HISTORY: CandlePoint[] = Array.from({ length: COUNT }, (_, i) => {
  const open = 50 + 20 * Math.sin(i);
  const close = 50 + 20 * Math.sin(i + 1);
  return {
    time: i * WIDTH,
    open,
    close,
    high: Math.max(open, close) + 2,
    low: Math.min(open, close) - 2,
    volume: 10 + (i % 7),
  };
});
const LIVE: CandlePoint = { time: COUNT * WIDTH, open: 50, close: 55, high: 56, low: 49, volume: 5 };

beforeAll(installMapperRegistry);

async function setup() {
  const { result } = await renderHook(() => {
    const engine = {
      canvasWidth: useSharedValue(400),
      canvasHeight: useSharedValue(300),
      timestamp: useSharedValue(NOW),
      displayWindow: useSharedValue(NOW + WIDTH),
      displayMin: useSharedValue(20),
      displayMax: useSharedValue(80),
      displayValue: useSharedValue(55),
    };
    const state = engine as unknown as SingleEngineState;
    const candles = useSharedValue(HISTORY);
    const live = useSharedValue<CandlePoint | null>(LIVE);
    const ticks = useSharedValue<LiveChartPoint[]>([]);
    // The chart draws from this bridge's outputs, not from the app's values.
    const bridge = useSingleChartReverseMorphInputs({
      isCandle: true,
      data: ticks,
      candles,
      liveCandle: live,
      hasData: useSharedValue(true),
      morphT: useSharedValue(1),
    });
    const width = useSharedValue(WIDTH);
    const m = CANDLE_METRICS_DEFAULTS;
    return {
      engine,
      candles,
      live,
      ticks,
      paths: useCandlePaths(state, PADDING, bridge.candlesEngine, bridge.liveEngine, width, m),
      bars: useVolumePaths(state, PADDING, bridge.candlesEngine, bridge.liveEngine, width, m, 40, 0),
    };
  });
  const chart = result.current;
  const args = () => {
    const e = chart.engine;
    const start = e.timestamp.get() - e.displayWindow.get();
    return [chart.candles.get(), chart.live.get(), PADDING, e.canvasWidth.get(), e.canvasHeight.get(), start, e.displayWindow.get()] as const;
  };
  /** The hooks' output must equal drawing everything from scratch. */
  const expectSameAsFullRebuild = () => {
    const { bodies, wicks } = buildCandleGeometry(
      ...args(), chart.engine.displayMin.get(), chart.engine.displayMax.get(), WIDTH,
    );
    const { bars } = buildVolumeGeometry(...args(), 40, WIDTH);
    const rects = (list: typeof bodies, up: boolean) =>
      list.filter((b) => b.up === up).map((b) => `R${b.x},${b.y},${b.w},${b.h}`);
    const lines = (up: boolean) =>
      wicks.filter((w) => w.up === up).flatMap((w) => [`M${w.x},${w.y1}`, `L${w.x},${w.y2}`]);
    expect(chart.paths.upBodiesPath.get()).toEqual(rects(bodies, true));
    expect(chart.paths.downBodiesPath.get()).toEqual(rects(bodies, false));
    expect(chart.paths.upWicksPath.get()).toEqual(lines(true));
    expect(chart.paths.downWicksPath.get()).toEqual(lines(false));
    expect(chart.bars.upBarsPath.get()).toEqual(rects(bars, true));
    expect(chart.bars.downBarsPath.get()).toEqual(rects(bars, false));
  };
  /** Drawing calls caused by `change`. */
  const drawnBy = (change: () => void) => {
    mockDrawn = 0;
    change();
    return mockDrawn;
  };
  return { ...chart, expectSameAsFullRebuild, drawnBy };
}

describe("useCandlePaths and useVolumePaths", () => {
  it("draws only the live candle on a price tick", async () => {
    const chart = await setup();
    chart.expectSameAsFullRebuild();
    // One body, one two-point wick, one volume bar.
    expect(chart.drawnBy(() => chart.live.set({ ...LIVE, close: 58, high: 59 }))).toBe(4);
    chart.expectSameAsFullRebuild();
  });

  it("moves the live candle to the other color when it reverses", async () => {
    const chart = await setup();
    chart.live.set({ ...LIVE, close: 45, low: 44 });
    chart.expectSameAsFullRebuild();
    chart.live.set({ ...LIVE, close: 52 });
    chart.expectSameAsFullRebuild();
    chart.live.set(null);
    chart.expectSameAsFullRebuild();
  });

  it("redraws candles edited in place with modify()", async () => {
    const chart = await setup();
    chart.candles.set(HISTORY.slice());
    chart.candles.modify((list) => {
      "worklet";
      list.shift();
      list.push({ ...LIVE, time: LIVE.time - 30 });
      return list;
    });
    chart.expectSameAsFullRebuild();
    chart.live.set({ ...LIVE });
    chart.live.modify((candle) => {
      "worklet";
      if (candle) candle.close = 45;
      return candle;
    });
    chart.expectSameAsFullRebuild();
  });

  it("draws nothing when only the eased price or the tick feed changes", async () => {
    const chart = await setup();
    expect(chart.drawnBy(() => chart.ticks.set([{ time: NOW, value: 56 }]))).toBe(0);
    expect(chart.drawnBy(() => chart.engine.displayValue.set(56))).toBe(0);
  });

  it.each([
    ["the window scrolls", (c: Awaited<ReturnType<typeof setup>>) => c.engine.timestamp.set(NOW + 20)],
    ["the price range changes", (c: Awaited<ReturnType<typeof setup>>) => c.engine.displayMax.set(90)],
    ["the canvas resizes", (c: Awaited<ReturnType<typeof setup>>) => c.engine.canvasWidth.set(320)],
    ["a candle closes", (c: Awaited<ReturnType<typeof setup>>) => {
      c.candles.set([...HISTORY.slice(1), LIVE]);
      c.live.set({ ...LIVE, time: LIVE.time + WIDTH, volume: 1 });
    }],
    ["the live volume becomes the tallest bar", (c: Awaited<ReturnType<typeof setup>>) => c.live.set({ ...LIVE, volume: 100 })],
  ])("matches a full rebuild after %s", async (_name, change) => {
    const chart = await setup();
    expect(chart.drawnBy(() => change(chart))).toBeGreaterThan(COUNT / 2);
    chart.expectSameAsFullRebuild();
  });
});
