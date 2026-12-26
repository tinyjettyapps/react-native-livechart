import { act, render } from "@testing-library/react-native";
import React, { type ReactElement } from "react";
import { makeMutable, type SharedValue } from "react-native-reanimated";
import { LiveChart } from "../src/components/LiveChart";
import { LiveChartSeries } from "../src/components/LiveChartSeries";
import type { PanScrollEngineRefs } from "../src/hooks/usePanScroll";
import type { CandlePoint, SeriesConfig, ViewportConfig } from "../src/types";
import { installMapperRegistry, mapperRunsDuring, runMapperPass } from "./support/mapperRuns";

jest.mock("react-native-worklets", () => ({
  ...jest.requireActual("react-native-worklets"),
  scheduleOnUI: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
  scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
}));

type Handler = (event: Record<string, unknown>, success?: boolean) => void;
type Handlers = Record<string, Handler | undefined>;
type Engine = Required<Pick<PanScrollEngineRefs, "viewEnd" | "viewWindow" | "displayWindow" | "canvasWidth">> & {
  timestamp: SharedValue<number>;
};

// Every frame runs the real mappers, which is slow on a busy machine.
jest.setTimeout(30_000);

// The latest gestures of every chart on screen, keyed by its engine's canvas width.
const mockPans = new Map<object, Handlers>();
const mockPinches = new Map<object, { engine: Engine; left: number; plotWidth: () => number; handlers: Handlers }>();
let mockButton: SharedValue<boolean> | null = null;
jest.mock("../src/hooks/usePanScroll", () => {
  const actual = jest.requireActual("../src/hooks/usePanScroll");
  return {
    ...actual,
    usePanScroll: (options: { engine: Engine }) => {
      const gesture = actual.usePanScroll(options);
      mockPans.set(options.engine.canvasWidth, gesture.handlers);
      return gesture;
    },
  };
});
jest.mock("../src/hooks/usePinchZoom", () => {
  const actual = jest.requireActual("../src/hooks/usePinchZoom");
  return {
    ...actual,
    usePinchZoom: (options: { engine: Engine; padding: { left: number; right: number } }) => {
      const gesture = actual.usePinchZoom(options);
      const { engine, padding } = options;
      mockPinches.set(engine.canvasWidth, {
        engine,
        left: padding.left,
        plotWidth: () => engine.canvasWidth.get() - padding.left - padding.right,
        handlers: gesture.handlers,
      });
      return gesture;
    },
  };
});
jest.mock("../src/hooks/useResetButton", () => {
  const actual = jest.requireActual("../src/hooks/useResetButton");
  return {
    ...actual,
    useResetButton: (options: unknown) => {
      const state = actual.useResetButton(options);
      mockButton = state.visible;
      return state;
    },
  };
});

const callbacks = new Map<number, (frame: object) => void>();
const active = new Set<number>();
installMapperRegistry();
(globalThis as Record<string, unknown>)._frameCallbackRegistry = {
  registerFrameCallback: (callback: () => void, id: number) => callbacks.set(id, callback),
  unregisterFrameCallback: (id: number) => {
    callbacks.delete(id);
    active.delete(id);
  },
  manageStateFrameCallback: (id: number, on: boolean) => {
    if (on) active.add(id);
    else active.delete(id);
  },
};
(globalThis as Record<string, unknown>)._getAnimationTimestamp = () => now;

const FRAME_MS = 1000 / 60;
const START = 1_700_000_000_000;
let now = START;
let animationFrames: ((time: number) => void)[] = [];
beforeEach(() => {
  now = START;
  mockPans.clear();
  mockPinches.clear();
  jest.spyOn(Date, "now").mockImplementation(() => now);
  animationFrames = [];
  jest.spyOn(globalThis, "requestAnimationFrame").mockImplementation((step) => animationFrames.push(step));
});
afterEach(() => jest.restoreAllMocks());

function frames(count: number) {
  for (let i = 0; i < count; i++) {
    now += FRAME_MS;
    const due = animationFrames;
    animationFrames = [];
    for (const step of due) step(now);
    for (const id of active) callbacks.get(id)!({ timestamp: now, timeSincePreviousFrame: FRAME_MS });
    runMapperPass(1);
  }
}

const seconds = START / 1000;
const history = () =>
  Array.from({ length: 600 }, (_, i) => ({ time: seconds - 599 + i, value: 100 + Math.sin(i / 5) }));
const lineProps = () => ({ data: makeMutable(history()), value: makeMutable(100) });
const GESTURES = { timeScroll: true, zoom: true, timeWindow: 60, windowBuffer: 0, pulse: false } as const;

const line = (props = {}) => <LiveChart {...lineProps()} {...GESTURES} {...props} />;
const candle = (props = {}) => (
  <LiveChart
    {...lineProps()}
    {...GESTURES}
    mode="candle"
    candleWidth={5}
    candles={makeMutable(
      Array.from({ length: 119 }, (_, i) => ({ time: seconds - 600 + i * 5, open: 100, high: 102, low: 99, close: 101 })),
    )}
    liveCandle={makeMutable<CandlePoint | null>({ time: seconds - 5, open: 101, high: 102, low: 100, close: 101 })}
    {...props}
  />
);
const series = (props = {}) => {
  const lines: SeriesConfig[] = [{ id: "a", data: history(), value: 100, color: "#3b82f6" }];
  return <LiveChartSeries series={makeMutable(lines)} {...GESTURES} dot={{ pulse: false }} {...props} />;
};
const KINDS = [["line", line], ["candles", candle], ["series", series]] as const;

/** The fingers on one chart. Positions are fractions of the plot, `scale` is what a pinch reports. */
function hands(index = 0) {
  const [key, { engine, left, plotWidth, handlers: pinch }] = [...mockPinches][index];
  const pan = () => mockPans.get(key)!;
  return {
    engine,
    isLive: () => engine.viewEnd.get() === null,
    /** Pixels between now and the right edge. */
    behind: () => ((now / 1000 - engine.timestamp.get()) / engine.displayWindow.get()) * plotWidth(),
    touch: (count: number) =>
      (count > 1 ? pinch.onTouchesDown : pinch.onTouchesUp)?.({ numberOfTouches: count }),
    dragStart: () => pan().onStart!({}),
    drag: (px: number) => pan().onChange!({ changeX: px, changeY: 0, translationY: 0 }),
    dragEnd: (velocityX = 0, isLifted = true, translationX = 1) =>
      pan().onEnd!({ velocityX, translationX }, isLifted),
    dragOver: () => pan().onFinalize!({}),
    pinchStart: () => pinch.onStart!({}),
    pinch: (scale: number, focal = 0.3, numberOfPointers = 2) =>
      pinch.onChange!({ scale, focalX: left + focal * plotWidth(), numberOfPointers }),
    pinchEnd: () => {
      pinch.onEnd!({}, true);
      pinch.onFinalize?.({});
    },
  };
}

async function show(chart: ReactElement) {
  const view = await render(chart);
  const sized = view.container.queryAll(({ props }) => props.onLayout !== undefined);
  await act(async () => {
    for (const { props } of sized) props.onLayout({ nativeEvent: { layout: { width: 400, height: 300 } } });
  });
  await act(async () => frames(5));
  return hands();
}
type Hands = Awaited<ReturnType<typeof show>>;

const scrollBack = (hand: Hands, px = 200) => {
  hand.dragStart();
  hand.drag(px);
  hand.dragEnd();
  hand.dragOver();
  frames(20);
};

describe.each(KINDS)("a pinch on live %s", (_kind, chart) => {
  it("changes how far back it reaches and stays live on every frame", async () => {
    const hand = await show(chart());
    const width = hand.engine.displayWindow.get();
    await act(async () => {
      hand.touch(2);
      hand.pinchStart();
      for (let i = 1; i <= 20; i++) {
        // In, then out, while the fingers slide.
        hand.pinch(i <= 10 ? 1 + i / 10 : 2 - (i - 10) * 0.15, 0.2 + i / 30);
        expect(hand.isLive()).toBe(true);
        frames(1);
        expect(Math.abs(hand.behind())).toBeLessThan(1);
        if (i === 10) expect(hand.engine.viewWindow.get()).toBeCloseTo(width / 2);
      }
      hand.pinchEnd();
      frames(20);
    });
    expect(hand.engine.viewWindow.get()).toBeCloseTo(width * 2);
    expect(hand.isLive()).toBe(true);
    expect(Math.abs(hand.behind())).toBeLessThan(1);
  });

  it("stays live with free space allowed past now", async () => {
    const hand = await show(chart({ timeScroll: { overscroll: 0.5 } }));
    await act(async () => {
      hand.pinchStart();
      hand.pinch(3, 0.9);
      hand.pinch(0.3, 0.9);
      hand.pinchEnd();
      frames(30);
    });
    expect(hand.isLive()).toBe(true);
  });

  it("goes back to live when the first finger dragged a little before the second landed", async () => {
    const hand = await show(chart());
    await act(async () => {
      hand.touch(1);
      hand.dragStart();
      hand.drag(8);
      frames(1);
      expect(hand.isLive()).toBe(false);
      hand.touch(2);
      // The scroll is cancelled at speed: it must not throw the chart into history.
      hand.dragEnd(2000, false);
      hand.dragOver();
      frames(3);
      hand.pinchStart();
      for (let i = 1; i <= 20; i++) {
        hand.pinch(1 + i / 20);
        frames(1);
      }
      hand.pinchEnd();
      expect(hand.isLive()).toBe(true);
    });
  });

  it("still gets back to live when a scroll starts again under the pinch", async () => {
    const hand = await show(chart());
    await act(async () => {
      hand.touch(1);
      hand.dragStart();
      hand.drag(8);
      hand.touch(2);
      hand.dragOver();
      hand.pinchStart();
      frames(2);
      hand.dragStart();
      frames(20);
    });
    expect(hand.isLive()).toBe(true);
  });

  it("ignores a scroll that runs on with one of the fingers", async () => {
    const hand = await show(chart());
    await act(async () => {
      hand.touch(1);
      hand.dragStart();
      hand.touch(2);
      // Before the pinch is recognized, during it, and after it.
      for (let i = 0; i < 5; i++) hand.drag(10);
      expect(hand.isLive()).toBe(true);
      hand.pinchStart();
      hand.pinch(2);
      hand.drag(30);
      hand.pinchEnd();
      hand.drag(30);
      hand.dragEnd(2000);
      hand.dragOver();
      frames(60);
    });
    expect(hand.isLive()).toBe(true);
    // One that starts under two fingers scrolls nothing either; the next touch does.
    await act(async () => {
      hand.touch(2);
      hand.dragStart();
      hand.touch(1);
      hand.drag(100);
      expect(hand.isLive()).toBe(true);
      hand.dragOver();
      hand.dragStart();
      hand.drag(100);
    });
    expect(hand.isLive()).toBe(false);
  });
});

describe.each(KINDS)("on %s", (_kind, chart) => {
  it("scrolls again after the system took a touch of two fingers away", async () => {
    const hand = await show(chart());
    await act(async () => {
      hand.touch(1);
      hand.touch(2);
      hand.pinchStart();
      hand.pinch(1.5);
      hand.pinchEnd(); // no finger was seen to lift
      hand.dragStart();
      hand.drag(100);
    });
    expect(hand.isLive()).toBe(false);
  });

  it("zooms around the fingers with free space scrolled into view", async () => {
    const hand = await show(chart({ timeScroll: { overscroll: 0.5 } }));
    await act(async () => {
      hand.dragStart();
      hand.drag(-120);
      const { engine } = hand;
      const end = engine.viewEnd.get()!;
      expect(end).toBeGreaterThan(now / 1000 + 5);
      const held = end - 0.7 * engine.displayWindow.get();
      hand.pinchStart();
      hand.pinch(1.2);
      expect(engine.viewEnd.get()! - 0.7 * engine.viewWindow.get()!).toBeCloseTo(held);
    });
  });
});

describe.each(KINDS)("a pinch on scrolled back %s", (_kind, chart) => {
  const timeAt = ({ engine }: Hands, focal: number) =>
    engine.viewEnd.get()! - (1 - focal) * engine.viewWindow.get()!;

  it("keeps the time under the fingers, whatever a third finger does", async () => {
    const hand = await show(chart());
    await act(async () => scrollBack(hand));
    const { engine } = hand;
    const held = engine.viewEnd.get()! - 0.7 * engine.displayWindow.get();
    await act(async () => {
      hand.pinchStart();
      hand.pinch(1.5);
      expect(timeAt(hand, 0.3)).toBeCloseTo(held);
      const before = [engine.viewEnd.get(), engine.viewWindow.get()];
      // The middle of three fingers is somewhere else.
      hand.pinch(1.5, 0.6, 3);
      expect([engine.viewEnd.get(), engine.viewWindow.get()]).toEqual(before);
      const third = timeAt(hand, 0.6);
      hand.pinch(2, 0.6, 3);
      expect(timeAt(hand, 0.6)).toBeCloseTo(third);
      expect(engine.viewWindow.get()).toBeCloseTo((before[1]! * 1.5) / 2);
      // One finger lifted: nothing moves until there are two again.
      const now2 = [engine.viewEnd.get(), engine.viewWindow.get()];
      hand.pinch(2.1, 0.9, 1);
      hand.pinch(2.1, 0.2, 2);
      expect([engine.viewEnd.get(), engine.viewWindow.get()]).toEqual(now2);
      hand.pinchEnd();
      frames(30);
    });
    expect(hand.isLive()).toBe(false);
  });

  it("goes live once zoomed out to now", async () => {
    const hand = await show(chart());
    await act(async () => {
      scrollBack(hand);
      expect(hand.isLive()).toBe(false);
      hand.pinchStart();
      hand.pinch(0.2);
      hand.pinchEnd();
      frames(5);
    });
    expect(hand.isLive()).toBe(true);
    expect(Math.abs(hand.behind())).toBeLessThan(1);
  });
});

it("does not throw a scroll that a second finger ends", async () => {
  const hand = await show(line());
  await act(async () => {
    hand.dragStart();
    hand.drag(200);
    const at = hand.engine.viewEnd.get()!;
    hand.touch(2);
    hand.dragEnd(3000, false);
    frames(30);
    expect(hand.engine.viewEnd.get()).toBeCloseTo(at);
    // The same speed with the finger lifted does.
    hand.dragEnd(3000);
    frames(30);
    expect(hand.engine.viewEnd.get()).toBeLessThan(at - 5);
  });
});

it("keeps to the window limits, and asks for older prices when zoomed out to them", async () => {
  const onReachStart = jest.fn();
  const hand = await show(line({ zoom: { minTimeWindow: 20, maxTimeWindow: 400 }, onReachStart }));
  await act(async () => {
    hand.pinchStart();
    hand.pinch(50);
    frames(2);
  });
  expect(hand.engine.displayWindow.get()).toBe(20);
  expect(onReachStart).not.toHaveBeenCalled();
  await act(async () => {
    hand.pinch(0.01);
    frames(2);
  });
  expect(hand.engine.displayWindow.get()).toBe(400);
  expect(onReachStart).toHaveBeenCalledTimes(1);
  expect(hand.isLive()).toBe(true);
});

it.each([["line", line], ["series", series]] as const)(
  "keeps the share of free space right of the newest price in %s",
  async (_kind, chart) => {
    const hand = await show(chart({ windowBuffer: 0.2 }));
    const ahead = () => -hand.behind();
    const before = ahead();
    expect(before).toBeGreaterThan(20);
    await act(async () => {
      hand.pinchStart();
      for (let i = 1; i <= 30; i++) {
        hand.pinch(1 + i / 30);
        frames(1);
      }
      hand.pinchEnd();
      frames(30);
    });
    expect(ahead()).toBeCloseTo(before, -1);
  },
);

it("leaves the view into the future for a zoomed live chart", async () => {
  const timeHorizon = { at: seconds + 30, progress: makeMutable(1) };
  const hand = await show(series({ timeHorizon }));
  expect(hand.behind()).toBeLessThan(-50);
  await act(async () => {
    hand.pinchStart();
    hand.pinch(2);
    frames(30);
    hand.pinchEnd();
    frames(30);
  });
  expect(hand.isLive()).toBe(true);
  expect(Math.abs(hand.behind())).toBeLessThan(1);
});

it("zooms live from the whole history", async () => {
  const hand = await show(series({ historyStartTime: seconds - 300 }));
  expect(hand.engine.displayWindow.get()).toBeCloseTo(300, -1);
  await act(async () => {
    hand.pinchStart();
    hand.pinch(2);
    frames(30);
    hand.pinchEnd();
    frames(30);
  });
  expect(hand.engine.displayWindow.get()).toBeCloseTo(150, -1);
  expect(hand.isLive()).toBe(true);
  expect(Math.abs(hand.behind())).toBeLessThan(1);
});

it("stays live while trading is closed", async () => {
  const hand = await show(line({ closedHours: [{ from: seconds - 40, to: seconds + 3600 }] }));
  const edge = hand.engine.timestamp.get();
  await act(async () => {
    hand.pinchStart();
    hand.pinch(2);
    frames(30);
    hand.pinchEnd();
    frames(30);
  });
  expect(hand.isLive()).toBe(true);
  expect(hand.engine.timestamp.get()).toBeCloseTo(edge, 1);
});

it("holds the picture of a paused chart at its right edge", async () => {
  const data = lineProps();
  const chart = (paused: boolean) => <LiveChart {...data} {...GESTURES} paused={paused} />;
  const view = await render(chart(false));
  const sized = view.container.queryAll(({ props }) => props.onLayout !== undefined);
  await act(async () => {
    for (const { props } of sized) props.onLayout({ nativeEvent: { layout: { width: 400, height: 300 } } });
    frames(5);
  });
  await view.rerender(chart(true));
  const hand = hands();
  const edge = hand.engine.timestamp.get();
  await act(async () => {
    frames(300);
    hand.pinchStart();
    hand.pinch(2);
    frames(30);
    hand.pinchEnd();
    frames(30);
  });
  expect(hand.engine.timestamp.get()).toBe(edge);
  expect(hand.engine.displayWindow.get()).toBeCloseTo(30);
});

it("shows the reset button for the zoom only, not for leaving live", async () => {
  const hand = await show(line({ resetButton: { showFor: { zoom: false } } }));
  await act(async () => {
    hand.pinchStart();
    for (let i = 1; i <= 20; i++) {
      hand.pinch(1 + i / 20);
      frames(1);
      expect(mockButton!.get()).toBe(false);
    }
    hand.pinchEnd();
    frames(30);
  });
  expect(mockButton!.get()).toBe(false);
});

describe("linked charts", () => {
  const link = (): ViewportConfig => ({
    end: makeMutable<number | null>(null),
    window: makeMutable<number | null>(null),
    windowSmoothing: false,
  });
  const showTwo = async () => {
    const viewport = link();
    await show(<>{line({ viewport })}{candle({ viewport })}</>);
    return { viewport, a: hands(0), b: hands(1) };
  };

  it("all stay live and level while one is pinched", async () => {
    const { viewport, a, b } = await showTwo();
    await act(async () => {
      a.pinchStart();
      for (let i = 1; i <= 30; i++) {
        a.pinch(1 + i / 30);
        frames(1);
        expect(viewport.end.get()).toBeNull();
        expect(Math.abs(b.behind())).toBeLessThan(1);
        expect(b.engine.displayWindow.get()).toBe(a.engine.displayWindow.get());
      }
      a.pinchEnd();
    });
    expect(b.engine.displayWindow.get()).toBeCloseTo(30);
  });

  it("add up two drags, one finger on each, and rest when both are gone", async () => {
    const { viewport, a, b } = await showTwo();
    await act(async () => {
      a.dragStart();
      b.dragStart();
      a.drag(60);
      b.drag(60);
    });
    const together = now / 1000 - viewport.end.get()!;
    await act(async () => {
      // Apart they cancel out.
      a.drag(30);
      b.drag(-30);
      expect(now / 1000 - viewport.end.get()!).toBeCloseTo(together);
      // One is thrown while the other still holds: the next move of that one takes over.
      a.dragEnd(1500);
      a.dragOver();
      frames(5);
      const thrown = viewport.end.get()!;
      b.drag(1);
      frames(10);
      expect(Math.abs(viewport.end.get()! - thrown)).toBeLessThan(1);
      b.dragEnd();
      b.dragOver();
      frames(60);
      const rest = viewport.end.get();
      frames(30);
      expect(viewport.end.get()).toBe(rest);
      // And either chart brings both back to live.
      b.dragStart();
      b.drag(-400);
      b.dragEnd(0, true, -400);
      b.dragOver();
      frames(30);
    });
    expect(viewport.end.get()).toBeNull();
    expect(Math.abs(a.behind())).toBeLessThan(1);
  });
});

it("runs the checks of the fading axes and the price pan only where they are used", async () => {
  const runs = async (props = {}) => {
    mockPinches.clear();
    const view = await render(line(props));
    const [, { engine }] = [...mockPinches][0];
    const count = mapperRunsDuring(() => engine.viewWindow.set(42));
    await view.unmount();
    return count;
  };
  const plain = await runs();
  // The check, and the fade it starts.
  expect(await runs({ axisAutoHide: true })).toBe(plain + 2);
  expect(await runs({ priceScroll: true })).toBe(plain + 1);

  // Turned on later, it watches from then on.
  mockPinches.clear();
  const data = lineProps();
  const chart = (axisAutoHide: boolean) => <LiveChart {...data} {...GESTURES} axisAutoHide={axisAutoHide} />;
  const view = await render(chart(false));
  await view.rerender(chart(true));
  const [, { engine }] = [...mockPinches][0];
  engine.viewWindow.set(41); // the first change is what later ones are compared with
  expect(mapperRunsDuring(() => engine.viewWindow.set(42))).toBe(plain + 2);
});
