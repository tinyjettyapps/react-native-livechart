import { act, render } from "@testing-library/react-native";
import { Skia } from "@shopify/react-native-skia";
import React, { type ReactElement, type ReactNode } from "react";
import type { GestureType } from "react-native-gesture-handler";
import { makeMutable, type SharedValue } from "react-native-reanimated";

import { TrendLine } from "../src/components/Drawing";
import { MovingAverage } from "../src/components/Indicator";
import { Atr, IndicatorPanel, Macd, Rsi, Stochastic, Volume } from "../src/components/IndicatorPanel";
import { LiveChart } from "../src/components/LiveChart";
import { LiveChartSeries } from "../src/components/LiveChartSeries";
import type { ChartEngineLayout } from "../src/core/useLiveChartEngine";
import type { YAxisEntry } from "../src/draw/grid";
import { resizedPanelHeight } from "../src/hooks/usePanelResize";
import { resolveTheme } from "../src/theme";
import type { LiveChartProps, LiveChartSeriesProps, SeriesConfig } from "../src/types";
import { installMapperRegistry, mapperRunsDuring, runMapperPass } from "./support/mapperRuns";

const mockGestureCounts: number[] = [];
let mockGesture: { toGestureArray(): GestureType[]; prepare(): void };
jest.mock("react-native-gesture-handler", () => ({
  ...jest.requireActual("react-native-gesture-handler"),
  GestureDetector: ({ gesture, children }: { gesture: typeof mockGesture; children: ReactElement }) => {
    mockGesture = gesture;
    mockGestureCounts.push(gesture.toGestureArray().length);
    return children;
  },
}));
let mockCrosshair: { gesture: GestureType; scrubActive: SharedValue<boolean>; scrubX: SharedValue<number> };
let mockEngine: ChartEngineLayout;
let mockRenders = 0;
function mockTracked(use: (...args: unknown[]) => typeof mockCrosshair) {
  return (...args: unknown[]) => {
    mockRenders++;
    mockEngine = args[0] as ChartEngineLayout;
    return (mockCrosshair = use(...args));
  };
}
jest.mock("../src/hooks/useCrosshair", () => {
  const actual = jest.requireActual("../src/hooks/useCrosshair");
  return { ...actual, useCrosshair: mockTracked(actual.useCrosshair) };
});
jest.mock("../src/hooks/useCrosshairSeries", () => {
  const actual = jest.requireActual("../src/hooks/useCrosshairSeries");
  return { ...actual, useCrosshairSeries: mockTracked(actual.useCrosshairSeries) };
});
let mockScroll: GestureType;
jest.mock("../src/hooks/usePanScroll", () => {
  const actual = jest.requireActual("../src/hooks/usePanScroll");
  return { ...actual, usePanScroll: (options: object) => (mockScroll = actual.usePanScroll(options)) };
});
let mockLabels: SharedValue<YAxisEntry[]>;
jest.mock("../src/hooks/useYAxis", () => {
  const actual = jest.requireActual("../src/hooks/useYAxis");
  return {
    ...actual,
    useYAxis: (...args: unknown[]) => {
      const axis = actual.useYAxis(...args);
      mockLabels = axis.yAxisEntries;
      return axis;
    },
  };
});

// The real frame callbacks and mappers, against a clock the test moves.
const callbacks = new Map<number, (frame: object) => void>();
const active = new Set<number>();
installMapperRegistry();
Object.assign(globalThis, {
  _frameCallbackRegistry: {
    registerFrameCallback: (callback: () => void, id: number) => callbacks.set(id, callback),
    unregisterFrameCallback: (id: number) => {
      callbacks.delete(id);
      active.delete(id);
    },
    manageStateFrameCallback: (id: number, on: boolean) => {
      if (on) active.add(id);
      else active.delete(id);
    },
  },
  _getAnimationTimestamp: () => now,
});
const FRAME_MS = 1000 / 60;
const START = 1_700_000_000_000;
let now = START;
let animationFrames: ((time: number) => void)[] = [];

/** Paths that remember their points. */
function recordingBuilder() {
  let points: number[][] = [];
  const builder: object = new Proxy({}, {
    get: (_, verb) => (...args: number[]) => {
      if (verb === "moveTo" || verb === "lineTo") points.push(args);
      if (verb !== "detach" && verb !== "build") return builder;
      const drawn = points;
      points = [];
      return { points: drawn };
    },
  });
  return builder;
}

beforeEach(() => {
  now = START;
  jest.spyOn(Date, "now").mockImplementation(() => now);
  animationFrames = [];
  jest.spyOn(globalThis, "requestAnimationFrame").mockImplementation((step) => animationFrames.push(step));
  jest.mocked(Skia.PathBuilder.Make).mockImplementation(recordingBuilder as never);
});
afterEach(() => jest.restoreAllMocks());

/** How many of the next frames made at least one mapper run. */
function busyFrames(frames: number): number {
  let busy = 0;
  for (let i = 0; i < frames; i++) {
    now += FRAME_MS;
    const ran = mapperRunsDuring(() => {
      const due = animationFrames;
      animationFrames = [];
      for (const step of due) step(now);
      for (const id of active) callbacks.get(id)!({ timestamp: now, timeSincePreviousFrame: FRAME_MS });
      runMapperPass(1);
    });
    if (ran > 0) busy++;
  }
  return busy;
}
const settle = () => act(async () => { busyFrames(150); });

const SIZE = 400;
const INSETS = { left: 20, right: 60, top: 10, bottom: 30 };
const DAY = 86_400;
const history = Array.from({ length: 200 }, (_, i) => ({
  time: START / 1000 - (199 - i) * 600, value: 100 + Math.sin(i / 5),
}));
const last = history[199].value;
type Extra = Partial<LiveChartProps & LiveChartSeriesProps>;
const CHARTS: [string, (children: ReactNode, extra?: Extra) => ReactElement][] = [
  ["LiveChart", (children, extra) => (
    <LiveChart
      data={singleData} value={singleValue} timeWindow={DAY} insets={INSETS} accentColor="#ff0000" theme="dark"
      pulse={false} line={{ width: 3 }} {...extra}
    >
      {children}
    </LiveChart>
  )],
  ["LiveChartSeries", (children, extra) => (
    <LiveChartSeries
      series={seriesData} timeWindow={DAY} insets={INSETS} accentColor="#ff0000" theme="dark"
      dot={{ pulse: false }} legend={false} line={{ width: 3 }} {...extra}
    >
      {children}
    </LiveChartSeries>
  )],
];
const singleData = makeMutable(history);
const singleValue = makeMutable(last);
const seriesData = makeMutable<SeriesConfig[]>([{ id: "btc", data: history, value: last }]);

const { line: dividerColor, gridLabel: markColor } = resolveTheme("#ff0000", "dark");

async function show(chart: ReactElement) {
  const view = await render(chart);
  const layout = { width: SIZE, height: SIZE };
  await act(async () => {
    for (const { props } of view.container.queryAll(({ props: all }) => all.onLayout !== undefined))
      props.onLayout({ nativeEvent: { layout } });
  });
  await settle();
  const drawn = (matches: (props: Record<string, unknown>) => boolean) =>
    view.container.queryAll(({ props }) => props.path !== undefined && matches(props))
      .map(({ props }) => (props.path as SharedValue<{ points: number[][] }>).get().points);
  return {
    ...view,
    update: async (next: ReactElement) => {
      await view.rerender(next);
      await settle();
    },
    /** Y of the highlighted divider, or `null` while there is none. */
    divider: () => drawn(({ strokeWidth, color }) => strokeWidth === 2 && color === dividerColor)[0]?.[0]?.[1] ?? null,
    /** Y of each edge's grab mark. */
    marks: () => (drawn(({ strokeWidth, color }) => strokeWidth === 4 && color === markColor)[0] ?? [])
      .filter((_, i) => i % 2 === 0).map(([, y]) => y),
    /** Top and bottom of the price plot's and each panel's clip area, from the top down. */
    boxes: () => {
      const all = view.container.queryAll(({ props }) => props.clip !== undefined && !props.invertClip).map(({ props }) => {
        const { y, height } = (props.clip as SharedValue<{ y: number; height: number }>).get();
        return `${y}-${y + height}`;
      });
      return [...new Set(all)].sort((a, b) => parseFloat(a) - parseFloat(b));
    },
  };
}

/** Every price label is where its price is, on a plot between these two Ys. */
function expectLabelsToFit(top: number, bottom: number) {
  const labels = mockLabels.get().filter(({ alpha }) => alpha > 0);
  expect(labels.length).toBeGreaterThan(1);
  const max = mockEngine.displayMax.get();
  const min = mockEngine.displayMin.get();
  // The visible prices, whatever the plot's height.
  expect([max, min].map((price) => Math.round(price))).toEqual([101, 99]);
  for (const { y, label } of labels) {
    expect(y).toBeCloseTo(top + ((max - Number(label)) / (max - min)) * (bottom - top), 3);
  }
}

type Handlers = Record<
  "onTouchesDown" | "onTouchesMove" | "onStart" | "onUpdate" | "onEnd" | "onFinalize",
  ((event: object, argument?: unknown) => void) | undefined
>;
const handlersOf = (gesture: GestureType) => gesture.handlers as unknown as Handlers;
const plotGestures = () => mockGesture.toGestureArray();
/** Two pans decide for themselves when they start. The drawings' goes first. */
const resizeGesture = () =>
  plotGestures().filter(({ config }) => (config as { manualActivation?: boolean }).manualActivation).at(-1);

/** Puts fingers down. Every gesture hears of it, as on a device. */
async function press(x: number, y: number, numberOfTouches = 1) {
  const failed = new Set<GestureType>();
  await act(async () => {
    const touch = { x, y };
    for (const gesture of plotGestures()) {
      if (gesture.config.enabled === false) continue;
      handlersOf(gesture).onTouchesDown?.(
        { allTouches: [touch], changedTouches: [touch], numberOfTouches },
        { fail: () => failed.add(gesture), activate: () => {}, begin: () => {}, end: () => {} },
      );
    }
  });
  return { isEdgeGrabbed: resizeGesture() !== undefined && !failed.has(resizeGesture()!) };
}
/** Moves the finger. `false` when the edge doesn't follow. */
async function move(x: number, y: number) {
  const resize = handlersOf(resizeGesture()!);
  const activate = jest.fn();
  await act(async () => {
    resize.onTouchesMove!({ allTouches: [{ x, y }] }, { activate });
    if (!activate.mock.calls.length) return;
    resize.onStart!({ x, y });
    resize.onUpdate!({ x, y });
  });
  return activate.mock.calls.length > 0;
}
const letGo = (success = true) =>
  act(async () => {
    const resize = handlersOf(resizeGesture()!);
    resize.onEnd!({}, success);
    resize.onFinalize!({}, success);
  });
async function drag(fromY: number, toY: number, x = 200) {
  await press(x, fromY);
  await move(x, toY);
  await letGo();
  await settle();
}

describe("a dragged height", () => {
  it("takes from the price plot, in whole px", () => {
    expect(resizedPanelHeight(72, 20.4, 200)).toBe(92);
    expect(resizedPanelHeight(72, -20.4, 200)).toBe(52);
  });

  it("keeps 32 px for the panel and 80 px for the plot", () => {
    expect(resizedPanelHeight(72, -500, 200)).toBe(32);
    expect(resizedPanelHeight(72, 500, 200)).toBe(192);
    expect(resizedPanelHeight(72, 500, 200.7)).toBe(192);
  });

  it("only shrinks where the plot is too small already", () => {
    expect(resizedPanelHeight(72, 10, 50)).toBe(72);
    expect(resizedPanelHeight(72, -10, 50)).toBe(62);
  });
});

describe.each(CHARTS)("in %s", (_, chart) => {
  const average = <MovingAverage period={3} />;

  it("drags a bottom panel's edge and fits everything to it in one render", async () => {
    const onResize = jest.fn();
    const view = await show(chart(<>{average}<Rsi resizable onResize={onResize} /><Atr height={50} /></>));
    expectLabelsToFit(10, 248);
    expect(view.boxes()).toEqual(["10-248", "248-320", "320-370"]);
    expect(view.marks()).toEqual([248]);

    await press(200, 250);
    const renders = mockRenders;
    expect(view.divider()).toBeNull();
    await move(200, 225);
    expect([view.divider(), view.marks()]).toEqual([223, [223]]);
    await move(260, 205.4);
    expect([view.divider(), view.marks()]).toEqual([203, [203]]);
    // The panels wait for the finger, and so does React.
    expect(view.boxes()).toEqual(["10-248", "248-320", "320-370"]);
    expect(mockRenders).toBe(renders);
    expect(onResize).not.toHaveBeenCalled();
    // A finger that holds still, or moves less than a pixel, draws nothing.
    expect(busyFrames(30)).toBe(0);
    const nudge = (y: number) => mapperRunsDuring(() => handlersOf(resizeGesture()!).onUpdate!({ x: 260, y }));
    expect([nudge(205.3), nudge(204), nudge(205.4)]).toEqual([0, 2, 2]);

    await letGo();
    expect(mockRenders).toBe(renders + 1);
    expect(onResize.mock.calls).toEqual([[117]]);
    expect([view.divider(), view.marks()]).toEqual([null, [203]]);
    expect(view.boxes()).toEqual(["10-203", "203-320", "320-370"]);

    await settle();
    expect(busyFrames(60)).toBe(0);
    expectLabelsToFit(10, 203);
  });

  it("drags a top panel's edge down to make it taller", async () => {
    const onResize = jest.fn();
    const view = await show(chart(<>{average}<Rsi position="top" resizable onResize={onResize} /><Atr position="top" height={50} /></>));
    expect(view.boxes()).toEqual(["10-82", "82-132", "132-370"]);
    await drag(82, 112);
    expect(view.boxes()).toEqual(["10-112", "112-162", "162-370"]);
    expectLabelsToFit(162, 370);
    expect(onResize.mock.calls).toEqual([[102]]);
  });

  it("stops at the smallest panel and the smallest plot", async () => {
    const view = await show(chart(<>{average}<Rsi resizable /></>));
    expect(view.boxes()).toEqual(["10-298", "298-370"]);
    await press(200, 298);
    await move(200, 390);
    expect(view.divider()).toBe(338);
    await move(200, 20);
    expect(view.divider()).toBe(90);
    await letGo();
    await settle();
    expect(view.boxes()).toEqual(["10-90", "90-370"]);
    await drag(90, 390);
    expect(view.boxes()).toEqual(["10-338", "338-370"]);
  });

  it("resizes the panel whose edge is nearest, and no other", async () => {
    const heights = { rsi: jest.fn(), atr: jest.fn() };
    const view = await show(chart(<>{average}<Rsi resizable onResize={heights.rsi} /><Atr height={50} resizable onResize={heights.atr} /></>));
    expect(view.marks()).toEqual([248, 320]);
    await drag(315, 295);
    expect(view.boxes()).toEqual(["10-228", "228-300", "300-370"]);
    expect([heights.rsi.mock.calls, heights.atr.mock.calls]).toEqual([[], [[70]]]);
    await drag(228, 238);
    expect(view.boxes()).toEqual(["10-238", "238-300", "300-370"]);
    expect(heights.rsi.mock.calls).toEqual([[62]]);

    // Two edges so close together that both are in reach.
    await view.unmount();
    const close = await show(chart(<>{average}<Rsi height={15} resizable /><Atr height={50} resizable /></>));
    await drag(311, 300);
    expect(close.boxes()).toEqual(["10-288", "288-320", "320-370"]);
  });

  it("keeps the dragged height until the app passes another one", async () => {
    const content = (height: number, label: string) => <>{average}<Rsi resizable height={height} label={label} /></>;
    const view = await show(chart(content(72, "RSI")));
    await drag(298, 268);
    expect(view.boxes()).toEqual(["10-268", "268-370"]);
    await view.update(chart(content(72, "Strength")));
    expect(view.boxes()).toEqual(["10-268", "268-370"]);
    await view.update(chart(content(60, "Strength")));
    expect(view.boxes()).toEqual(["10-310", "310-370"]);
  });

  it("follows an app that stores another height than the dragged one", async () => {
    let store!: (height: number) => void;
    function App() {
      const [height, setHeight] = React.useState(72);
      store = setHeight;
      return chart(<>{average}<Rsi resizable height={height} onResize={(next) => store(Math.round(next / 50) * 50)} /></>);
    }
    const view = await show(<App />);
    await drag(298, 268);
    expect(view.boxes()).toEqual(["10-270", "270-370"]);
    expect(view.divider()).toBeNull();
  });

  it("changes nothing when the drag is cancelled or the finger hardly moves", async () => {
    const onResize = jest.fn();
    const view = await show(chart(<>{average}<Rsi resizable onResize={onResize} /></>));
    await press(200, 298);
    await move(200, 250);
    // A second finger, for a pinch.
    expect(await press(200, 250, 2)).toEqual({ isEdgeGrabbed: false });
    await letGo(false);
    expect(view.divider()).toBeNull();

    await press(200, 298);
    expect(await move(202, 295)).toBe(false);
    await letGo();
    await settle();
    expect(view.boxes()).toEqual(["10-298", "298-370"]);
    expect(onResize).not.toHaveBeenCalled();
  });

  it("puts no gesture on a chart without children, nor marks without a resizable panel", async () => {
    const view = await show(chart(null));
    expect(resizeGesture()).toBeUndefined();
    await view.update(chart(<>{average}<Rsi /></>));
    expect((await press(200, 298)).isEdgeGrabbed).toBe(false);
    expect(view.marks()).toEqual([]);
    await view.update(chart(<>{average}<Rsi resizable /><Atr height={50} /></>));
    expect((await press(200, 248)).isEdgeGrabbed).toBe(true);
    await letGo(false);
    expect((await press(200, 320)).isEdgeGrabbed).toBe(false);
  });

  it("has the same gestures before and after a resizable panel registers", async () => {
    // Another number of them makes react-native-gesture-handler attach them all again.
    mockGestureCounts.length = 0;
    const view = await show(chart(<>{average}<Rsi resizable /></>));
    expect((await press(200, 298)).isEdgeGrabbed).toBe(true);
    await letGo(false);
    await view.update(chart(<>{average}<Rsi /></>));
    expect((await press(200, 298)).isEdgeGrabbed).toBe(false);
    await view.update(chart(average));
    expect(mockGestureCounts.length).toBeGreaterThan(3);
    expect(new Set(mockGestureCounts).size).toBe(1);
  });

  it("never makes a touch wait for a gesture that is off", async () => {
    // On web, one that starts disabled still begins, and holds up all that wait for it.
    for (const children of [average, <Rsi key="rsi" />, <TrendLine key="line" />]) {
      const view = await show(chart(children));
      mockGesture.prepare();
      const awaited = plotGestures().flatMap(({ config }) => (config.requireToFail ?? []) as GestureType[]);
      expect(awaited.length).toBeGreaterThan(0);
      expect(awaited.filter(({ config }) => config.enabled === false)).toEqual([]);
      await view.unmount();
    }
  });

  it("keeps a new drag going while the last one is laid out", async () => {
    const onResize = jest.fn();
    const view = await show(chart(<>{average}<Rsi resizable onResize={onResize} /></>));
    await press(200, 298);
    await move(200, 292);
    await act(async () => {
      const resize = handlersOf(resizeGesture()!);
      const touch = { x: 200, y: 292 };
      resize.onEnd!({}, true);
      resize.onFinalize!({}, true);
      // Back before React heard of the release.
      resize.onTouchesDown!({ allTouches: [touch], numberOfTouches: 1 }, { fail: jest.fn() });
      resize.onStart!({ x: 200, y: 280 });
    });
    expect(view.divider()).not.toBeNull();
    await letGo();
    await settle();
    expect(onResize).toHaveBeenCalledTimes(2);
    expect(view.divider()).toBeNull();
  });

  it("leaves a drawing on the edge to the drawing", async () => {
    const panel = <Rsi resizable />;
    const view = await show(chart(<>{average}{panel}</>));
    // Along the plot's bottom edge.
    const value = mockEngine.displayMin.get();
    const line = (onChange?: () => void) => chart(
      <>{average}{panel}<TrendLine from={{ time: 0, value }} to={{ time: 1e10, value }} onChange={onChange} /></>,
    );
    await view.update(line());
    expect((await press(200, 298)).isEdgeGrabbed).toBe(true);
    await letGo(false);
    await view.update(line(() => {}));
    expect((await press(200, 298)).isEdgeGrabbed).toBe(false);
  });

  it("costs nothing extra per frame", async () => {
    const runsPerFrame = async (isResizable: boolean) => {
      const view = await show(chart(<>{average}<Rsi resizable={isResizable} /></>));
      const step = ({ get, set }: { get: () => number; set: (next: number) => void }) =>
        mapperRunsDuring(() => set(get() + 0.5));
      const runs = [step(mockEngine.timestamp), step(mockEngine.displayMax)];
      await view.unmount();
      return runs;
    };
    const plain = await runsPerFrame(false);
    expect(Math.min(...plain)).toBeGreaterThan(5);
    expect(await runsPerFrame(true)).toEqual(plain);
  });

  it("keeps the crosshair and scrolling off the edge, and only there", async () => {
    await show(chart(<>{average}<Rsi resizable /></>, { timeScroll: true }));
    const startScrub = (x: number, y: number) =>
      act(async () => {
        now += 1000;
        handlersOf(mockCrosshair.gesture).onStart!({ x, y });
        handlersOf(mockCrosshair.gesture).onUpdate!({ x, y });
      });
    const endScrub = () => act(async () => handlersOf(mockCrosshair.gesture).onFinalize!({}, true));

    for (const y of [288, 298, 308]) {
      expect((await press(200, y)).isEdgeGrabbed).toBe(true);
      await startScrub(200, y);
      expect([mockCrosshair.scrubActive.get(), mockCrosshair.scrubX.get()]).toEqual([false, -1]);
      await endScrub();
      await letGo(false);
    }
    // Beyond its reach, and beside the plot.
    for (const [x, y] of [[200, 287], [200, 309], [10, 298], [350, 298]]) {
      expect((await press(x, y)).isEdgeGrabbed).toBe(false);
      await startScrub(x, y);
      expect(mockCrosshair.scrubActive.get()).toBe(true);
      await endScrub();
    }

    mockGesture.prepare();
    for (const other of [mockCrosshair.gesture, mockScroll])
      expect(other.config.requireToFail).toContain(resizeGesture());
  });

  it("lets go of the crosshair when the panel is removed during a drag", async () => {
    const view = await show(chart(<>{average}<Rsi resizable /></>));
    await press(200, 298);
    await move(200, 250);
    await view.update(chart(average));
    expect(view.boxes()).toEqual(["10-370"]);
    await act(async () => handlersOf(mockCrosshair.gesture).onStart!({ x: 200, y: 100 }));
    expect(mockCrosshair.scrubActive.get()).toBe(true);
    await view.update(chart(<>{average}<Rsi resizable /></>));
    expect(view.divider()).toBeNull();
  });

  it.each<[string, Extra]>([
    ["sleeping", { paused: true, autoSleep: true }],
    ["static", { static: true }],
  ])("works on a %s chart without waking it for the drag", async (_name, extra) => {
    const view = await show(chart(<>{average}<Rsi resizable /></>, extra));
    const isAsleep = () => active.size === 0 && animationFrames.length === 0;
    expect(isAsleep()).toBe(true);
    await press(200, 298);
    await move(200, 200);
    expect(view.divider()).toBe(200);
    expect(isAsleep()).toBe(true);
    await letGo();
    await settle();
    expect(view.boxes()).toEqual(["10-200", "200-370"]);
    expect(busyFrames(60)).toBe(0);
    expectLabelsToFit(10, 200);
  });

  it("resizes every kind of panel", async () => {
    const onResize = jest.fn();
    const panel = { height: 40, resizable: true, onResize };
    const view = await show(chart(
      <>
        {average}
        <Volume {...panel} /><Macd {...panel} /><Stochastic {...panel} /><Atr {...panel} />
        <IndicatorPanel {...panel}>{average}</IndicatorPanel>
      </>,
    ));
    expect(view.marks()).toEqual([170, 210, 250, 290, 330]);
    for (const y of [170, 210, 250, 290, 330]) await drag(y, y + 5);
    expect(onResize.mock.calls).toEqual([[35], [35], [35], [35], [35]]);
  });
});

it("leaves a draggable reference line at the edge to its own drag", async () => {
  const [, chart] = CHARTS[0];
  const lines = (draggable: boolean) => ({ referenceLines: [{ id: "order", value: 0, excludeFromRange: true, draggable }] });
  // Far below the range, so it is pinned to the bottom of the plot.
  const view = await show(chart(<Rsi resizable />, lines(true)));
  // The drawings' pan comes first.
  const [, lineDrag, resize] = plotGestures().filter(
    ({ config }) => (config as { manualActivation?: boolean }).manualActivation,
  );
  const fail = jest.fn();
  const touch = { x: 200, y: 298 };
  const event = { allTouches: [touch], changedTouches: [touch], numberOfTouches: 1 };
  handlersOf(resize).onTouchesDown!(event, { fail });
  expect(fail).toHaveBeenCalledTimes(1);
  mockGesture.prepare();
  expect(resize.config.requireToFail).toContain(lineDrag);

  await view.update(chart(<Rsi resizable />, lines(false)));
  expect((await press(200, 298)).isEdgeGrabbed).toBe(true);
});
