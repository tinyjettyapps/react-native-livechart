import { matchFont } from "@shopify/react-native-skia";
import { act, render } from "@testing-library/react-native";
import { makeMutable, type SharedValue } from "react-native-reanimated";
import { LiveChart } from "../src/components/LiveChart";
import { SharedScrub } from "../src/components/SharedScrub";
import type { SingleEngineState } from "../src/core/useLiveChartEngine";
import { DEFAULT_PADDING } from "../src/draw/line";
import { useCrosshair } from "../src/hooks/useCrosshair";
import type { ClosedHours } from "../src/math/closedHours";
import { resolveTheme } from "../src/theme";
import type { CandlePoint, LiveChartProps, ScrubPoint } from "../src/types";
import { inOneFrame, installMapperRegistry, mapperRunsDuring, runMapperPass } from "./support/mapperRuns";

jest.mock("react-native-worklets", () => ({
  ...jest.requireActual("react-native-worklets"),
  scheduleOnUI: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
  scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
}));
jest.mock("../src/components/SharedScrub", () => {
  const actual = jest.requireActual("../src/components/SharedScrub");
  return { ...actual, SharedScrub: jest.fn(actual.SharedScrub) };
});
const mockSharedScrub = jest.mocked(SharedScrub);
installMapperRegistry();

const T0 = 1_700_000_000;
const WINDOW = 60;
const WIDTH = 400;
const padding = DEFAULT_PADDING;
const plotWidth = WIDTH - padding.left - padding.right;
const xAt = (time: number, now = T0 + WINDOW) =>
  padding.left + ((time - (now - WINDOW)) / WINDOW) * plotWidth;
const font = matchFont({ fontSize: 12 });
const palette = resolveTheme("#3b82f6", "dark");

function makeEngine(scale: number) {
  const data = Array.from({ length: WINDOW + 1 }, (_, i) => ({ time: T0 + i, value: scale + i }));
  return {
    data: makeMutable(data),
    value: makeMutable(scale + WINDOW),
    displayValue: makeMutable(scale + WINDOW),
    displayMin: makeMutable(scale),
    displayMax: makeMutable(scale + WINDOW),
    displayWindow: makeMutable(WINDOW),
    canvasWidth: makeMutable(WIDTH),
    canvasHeight: makeMutable(200),
    timestamp: makeMutable(T0 + WINDOW),
  } as unknown as SingleEngineState;
}

interface Options {
  latch?: boolean;
  candles?: SharedValue<CandlePoint[]>;
  freeCrosshair?: boolean;
  clampToLatest?: boolean;
  closedHours?: ClosedHours | null;
  enabled?: boolean;
  isShared?: boolean;
  frameGate?: SharedValue<boolean>;
}

type Crosshair = ReturnType<typeof useCrosshair>;
interface Chart {
  engine: SingleEngineState;
  crosshair: Crosshair;
  onScrub: jest.Mock<void, [ScrubPoint | null]>;
  onGestureStart: jest.Mock;
}

function Linked({
  chart,
  sharedTime,
  latch = false,
  candles,
  freeCrosshair = false,
  clampToLatest = false,
  closedHours = null,
  enabled = true,
  isShared = true,
  frameGate,
}: Options & { chart: Chart; sharedTime: SharedValue<number | null> }) {
  const crosshair = useCrosshair(
    chart.engine, padding, palette, String, String, font, enabled, chart.onScrub,
    { mode: candles ? "candle" : "line", candles, candleWidthSecs: 10, freeCrosshair, sharedTime: isShared ? sharedTime : undefined, closedHours },
    0, chart.onGestureStart, undefined, null, undefined, undefined, undefined, "side", true, true, 8,
    0, undefined, false, false, undefined, undefined, undefined, clampToLatest, latch,
  );
  chart.crosshair = crosshair;
  return enabled && isShared ? (
    <SharedScrub
      sharedTime={sharedTime}
      closedHours={closedHours}
      latch={latch}
      scrubTime={crosshair.scrubTime}
      scrubGestureActive={crosshair.scrubGestureActive}
      latchedTime={crosshair.latchedTime}
      publishedTime={crosshair.publishedTime}
      freeY={crosshair.freeY}
      frameGate={frameGate}
    />
  ) : null;
}

type Handler = (event: { x: number; y: number }, success?: boolean) => void;

async function setup(options: Options | Options[] = {}) {
  const sharedTime = makeMutable<number | null>(null);
  const all = Array.isArray(options) ? options : [options, options, options];
  const charts = all.map(
    (_, i) =>
      ({ engine: makeEngine(100 * (i + 1)), onScrub: jest.fn(), onGestureStart: jest.fn() }) as unknown as Chart,
  );
  const tree = (shown: number[], changes: Options = {}) => (
    <>
      {shown.map((i) => (
        <Linked key={i} chart={charts[i]} sharedTime={sharedTime} {...all[i]} {...changes} />
      ))}
    </>
  );
  const everything = charts.map((_, i) => i);
  const screen = await render(tree(everything));
  // Everything the finger changes shows on all charts after one pass.
  const call = (i: number, name: string, ...args: Parameters<Handler>) =>
    act(async () => {
      const gesture = name === "tap" ? charts[i].crosshair.tapGesture : charts[i].crosshair.gesture;
      const handlers = (gesture as unknown as { handlers: Record<string, Handler> }).handlers;
      inOneFrame(() => handlers[name === "tap" ? "onEnd" : name](...args));
    });
  return {
    charts,
    sharedTime,
    down: (i: number, time: number, y = 80) => call(i, "onStart", { x: xAt(time), y }),
    move: (i: number, time: number, y = 80) => call(i, "onUpdate", { x: xAt(time), y }),
    lift: async (i: number) => {
      await call(i, "onFinalize", { x: 0, y: 0 });
      runMapperPass(1);
    },
    tap: (i: number) => call(i, "tap", { x: 100, y: 80 }, true),
    show: (shown: number[]) => screen.rerender(tree(shown)),
    change: (changes: Options) => screen.rerender(tree(everything, changes)),
    times: () => charts.map(({ crosshair }) => (crosshair.scrubActive.get() ? Math.round(crosshair.scrubTime.get()) - T0 : null)),
  };
}

describe("scrub.sharedTime", () => {
  it("shows the touched chart's time on every chart, each with its own price", async () => {
    const view = await setup();
    await view.down(1, T0 + 20);
    expect(view.times()).toEqual([20, 20, 20]);
    expect(view.charts.map((c) => Math.round(c.crosshair.scrubValue.get()!))).toEqual([120, 220, 320]);
    await view.move(1, T0 + 35);
    expect(view.times()).toEqual([35, 35, 35]);
    for (const { crosshair } of view.charts) expect(crosshair.scrubX.get()).toBeCloseTo(xAt(T0 + 35));

    await view.lift(1);
    expect(view.times()).toEqual([null, null, null]);
    expect(view.sharedTime.get()).toBeNull();
  });

  it("calls every chart's onScrub, ends each once, and starts a gesture only on the touched one", async () => {
    const view = await setup();
    await view.down(0, T0 + 20);
    for (const [i, { onScrub }] of view.charts.entries()) {
      expect(onScrub).toHaveBeenLastCalledWith(expect.objectContaining({ value: expect.closeTo(100 * (i + 1) + 20) }));
    }
    await view.lift(0);
    for (const { onScrub } of view.charts) {
      expect(onScrub.mock.calls.filter(([point]) => point === null)).toHaveLength(1);
      expect(onScrub).toHaveBeenLastCalledWith(null);
    }
    expect(view.charts.map((c) => c.onGestureStart.mock.calls.length)).toEqual([1, 0, 0]);
    // Nothing locks scrolling on a chart that has no finger on it.
    await view.down(0, T0 + 20);
    expect(view.charts.map((c) => c.crosshair.scrubGestureActive.get())).toEqual([true, false, false]);
  });

  it("follows the last finger to move, and the other one once that lifts", async () => {
    const view = await setup();
    await view.down(0, T0 + 10);
    await view.down(1, T0 + 40);
    expect(view.times()).toEqual([10, 40, 40]);
    await view.move(0, T0 + 15);
    expect(view.times()).toEqual([15, 40, 15]);
    await view.lift(0);
    expect(view.times()).toEqual([40, 40, 40]);
    await view.lift(1);
    expect(view.times()).toEqual([null, null, null]);
  });

  it("clears the crosshair when the touched chart is removed", async () => {
    const view = await setup();
    await view.down(2, T0 + 20);
    await view.show([0, 1]);
    expect(view.sharedTime.get()).toBeNull();
    expect(view.times().slice(0, 2)).toEqual([null, null]);
  });

  it("leaves another chart's crosshair up when a chart is removed", async () => {
    const view = await setup();
    await view.down(0, T0 + 20);
    await view.show([0, 1]);
    expect(view.times().slice(0, 2)).toEqual([20, 20]);
  });

  it("lets the app place and clear the crosshair", async () => {
    const view = await setup();
    await act(async () => view.sharedTime.set(T0 + 25));
    expect(view.times()).toEqual([25, 25, 25]);
    await act(async () => view.sharedTime.set(null));
    expect(view.times()).toEqual([null, null, null]);
  });

  it("hides the crosshair where the time is off screen", async () => {
    const view = await setup();
    await view.down(0, T0 + 5);
    await act(async () => view.charts[1].engine.timestamp.set(T0 + WINDOW + 20));
    expect(view.times()).toEqual([5, null, 5]);
    expect(view.charts[1].onScrub).toHaveBeenLastCalledWith(null);
  });

  it("stops at the newest point of a chart that is behind", async () => {
    const view = await setup({ clampToLatest: true });
    await act(async () => view.charts[1].engine.data.set([{ time: T0, value: 1 }, { time: T0 + 50, value: 2 }]));
    await view.down(0, T0 + 55);
    expect(view.times()).toEqual([55, 50, 55]);
    await act(async () => view.charts[1].engine.data.set([]));
    expect(view.times()).toEqual([55, null, 55]);
  });

  it("reads the candle at the time", async () => {
    const candles = makeMutable<CandlePoint[]>(
      Array.from({ length: 6 }, (_, i) => ({ time: T0 + 10 * i, open: i, high: i, low: i, close: i })),
    );
    const view = await setup([{}, { candles }]);
    await view.down(0, T0 + 34);
    expect(view.charts[1].crosshair.scrubCandle!.get()?.time).toBe(T0 + 30);
  });

  it("matches real times between charts that hide closed hours and ones that don't", async () => {
    // An hour closed, 30 s into the window.
    const closedHours = { from: [T0 + 30], to: [T0 + 3630], seam: [T0 + 30] } as unknown as ClosedHours;
    const view = await setup([{ closedHours }, { closedHours: null }]);
    await view.down(0, T0 + 40);
    expect(view.sharedTime.get()).toBeCloseTo(T0 + 3640);
    await view.lift(0);
    await act(async () => view.sharedTime.set(T0 + 20));
    expect(view.times()).toEqual([20, 20]);
  });

  it("keeps a latched crosshair up everywhere until any chart is tapped", async () => {
    const view = await setup({ latch: true });
    await view.down(0, T0 + 20);
    await view.lift(0);
    expect(view.times()).toEqual([20, 20, 20]);
    await view.tap(2);
    expect(view.times()).toEqual([null, null, null]);
    for (const { onScrub } of view.charts) expect(onScrub).toHaveBeenLastCalledWith(null);
  });

  it("draws the horizontal guide only where the finger was", async () => {
    const view = await setup({ latch: true, freeCrosshair: true });
    await view.down(0, T0 + 20, 70);
    await view.lift(0);
    expect(view.charts.map((c) => c.crosshair.freeY!.get())).toEqual([70, -1, -1]);
    await view.down(1, T0 + 30, 90);
    expect(view.charts.map((c) => c.crosshair.freeY!.get())).toEqual([-1, 90, -1]);
  });

  it("skips a chart that stands still, and catches it up", async () => {
    const frameGate = makeMutable<boolean>(false);
    const view = await setup([{}, { frameGate }]);
    await view.down(0, T0 + 20);
    expect(view.times()).toEqual([20, null]);
    await act(async () => frameGate.set(true));
    expect(view.times()).toEqual([20, 20]);
    await act(async () => frameGate.set(false));
    await view.lift(0);
    expect(view.sharedTime.get()).toBeNull();
    await act(async () => frameGate.set(true));
    expect(view.times()).toEqual([null, null]);
  });

  it("drops the crosshair when scrubbing is turned off", async () => {
    const view = await setup();
    await view.down(0, T0 + 20);
    await view.change({ enabled: false });
    expect(view.times().slice(1)).toEqual([null, null]);
    expect(view.sharedTime.get()).toBeNull();
  });

  it("adds one calculation to a chart's frame at rest", async () => {
    const runs = async (options: Options) => {
      const { charts } = await setup([options]);
      return mapperRunsDuring(() => charts[0].engine.timestamp.set(T0 + WINDOW + 1));
    };
    expect(await runs({})).toBe((await runs({ isShared: false })) + 1);
  });

  it("works through LiveChart, in either mode, and not with an order ticket", async () => {
    const sharedTime = makeMutable<number | null>(null);
    const chart = (id: string, props: Partial<LiveChartProps>) => (
      <LiveChart
        key={id}
        data={makeMutable([{ time: T0, value: 1 }])}
        value={makeMutable(1)}
        scrub={{ sharedTime }}
        {...props}
      />
    );
    const before = mockSharedScrub.mock.calls.length;
    const screen = await render(
      <>
        {chart("line", {})}
        {chart("candle", { mode: "candle", candles: makeMutable<CandlePoint[]>([]), candleWidth: 10 })}
      </>,
    );
    const mounted = mockSharedScrub.mock.calls.slice(before).map(([props]) => props.sharedTime);
    expect(new Set(mounted)).toEqual(new Set([sharedTime]));
    expect(mounted.length).toBeGreaterThanOrEqual(2);
    await screen.unmount();

    mockSharedScrub.mockClear();
    await render(<>{chart("ticket", { scrubAction: true })}{chart("off", { scrub: true })}</>);
    expect(mockSharedScrub).not.toHaveBeenCalled();
  });
});
