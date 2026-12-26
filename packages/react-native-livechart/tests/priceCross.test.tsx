import { act, render } from "@testing-library/react-native";
import React, { type ReactNode } from "react";
import type { ComposedGesture, GestureType } from "react-native-gesture-handler";
import { makeMutable, type SharedValue } from "react-native-reanimated";

import { LiveChart } from "../src/components/LiveChart";
import type { SingleEngineState } from "../src/core/useLiveChartEngine";
import type { useReferenceDrag } from "../src/hooks/useReferenceDrag";
import type { CandlePoint, LiveChartProps, PriceCrossEvent, ReferenceLine } from "../src/types";
import { installMapperRegistry, mapperCount, mapperRunsDuring, runMapperPass } from "./support/mapperRuns";

let mockEngine: SingleEngineState;
jest.mock("../src/core/useLiveChartEngine", () => {
  const actual = jest.requireActual("../src/core/useLiveChartEngine");
  return {
    ...actual,
    useLiveChartEngine: (...args: unknown[]) => (mockEngine = actual.useLiveChartEngine(...args)),
  };
});
let mockDrag: ReturnType<typeof useReferenceDrag>;
jest.mock("../src/hooks/useReferenceDrag", () => {
  const actual = jest.requireActual("../src/hooks/useReferenceDrag");
  return { ...actual, useReferenceDrag: (...args: unknown[]) => (mockDrag = actual.useReferenceDrag(...args)) };
});
let mockGesture: ComposedGesture;
const mockGestureCounts: number[] = [];
jest.mock("react-native-gesture-handler", () => ({
  ...jest.requireActual("react-native-gesture-handler"),
  GestureDetector: ({ gesture, children }: { gesture: ComposedGesture; children: ReactNode }) => {
    mockGesture = gesture;
    mockGestureCounts.push(gesture.toGestureArray().length);
    return children;
  },
}));
let inFlight: (() => void)[] | null = null;
// Patched like the support file does it: the index re-exports this through a getter.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const threads = require("react-native-worklets/lib/module/threads.native");
const { scheduleOnRN } = threads;
threads.scheduleOnRN = (fn: (...args: unknown[]) => void, ...args: unknown[]) => {
  if (inFlight) inFlight.push(() => fn(...args));
  else scheduleOnRN(fn, ...args);
};
/** A price whose crossings only arrive after `change`. */
async function tradeThen(price: number, change: () => unknown) {
  const waiting: (() => void)[] = (inFlight = []);
  await trade(price);
  inFlight = null;
  await change();
  await act(async () => waiting.forEach((arrive) => arrive()));
  return waiting.length;
}

// Its frame callbacks never fire: whatever is reported here didn't need the engine.
installMapperRegistry();

const NOW = 1_700_000_000;
const data = makeMutable([{ time: NOW - 20, value: 90 }, { time: NOW - 1, value: 110 }]);
let value: SharedValue<number>;
beforeEach(() => {
  value = makeMutable(99);
});
const chart = (referenceLines?: ReferenceLine[], props: Partial<LiveChartProps> = {}) => (
  <LiveChart data={data} value={value} nowOverride={NOW} referenceLines={referenceLines} {...props} />
);

/** Writes prices like a feed does. */
const trade = (...prices: number[]) => act(async () => prices.forEach((price) => value.set(price)));
/** A callback and what it was told, as "up 100 at 101". */
function recorder() {
  const told: string[] = [];
  const onCross = ({ direction, value: at, price }: PriceCrossEvent) => void told.push(`${direction} ${at} at ${price}`);
  return { told, onCross };
}

describe("onCross", () => {
  it.each<[string, Partial<LiveChartProps>, Partial<ReferenceLine>]>([
    ["a live chart", {}, {}],
    ["a paused chart", { paused: true }, {}],
    ["a static chart", { static: true }, {}],
    ["a sleeping chart", { paused: true, autoSleep: true }, {}],
    ["a chart that may not draw", { isFrameLoopActive: makeMutable(false) }, {}],
    ["a chart scrolled back", { timeScroll: true, viewport: { window: makeMutable<number | null>(null), end: makeMutable<number | null>(NOW - 500) } }, {}],
    ["candles", { mode: "candle", candles: makeMutable<CandlePoint[]>([]), candleWidth: 60 }, {}],
    ["a line that is off screen", { maxValue: 50 }, { excludeFromRange: true, offAxis: "hide" }],
  ])("reports each crossing on %s", async (_, props, line) => {
    const { told, onCross } = recorder();
    await render(chart([{ value: 100, ...line, onCross }], props));
    await trade(99.5, 101);
    expect(told).toEqual(["up 100 at 101"]);
    // Even two within one frame.
    await trade(102, 100, 98, 103);
    expect(told.slice(1)).toEqual(["down 100 at 98", "up 100 at 103"]);
  });

  it("tells each line apart, with the callback of the last render", async () => {
    const stale = jest.fn();
    const calls: string[] = [];
    const lines = (note?: string): ReferenceLine[] =>
      [100, 105, 110].map((at) => ({ value: at, onCross: note ? () => calls.push(`${note} ${at}`) : stale }));
    const view = await render(chart(lines()));
    await view.rerender(chart(lines("new")));
    await trade(106);
    expect(calls).toEqual(["new 100", "new 105"]);
    expect(stale).not.toHaveBeenCalled();
  });

  it("fires for the price, never for the line", async () => {
    const { told, onCross } = recorder();
    const line = { id: "a", value: 100, onCross };
    const view = await render(chart([line]));
    // Moved across the price and back, joined by another beyond it, passed again.
    await view.rerender(chart([{ ...line, value: 98 }]));
    await view.rerender(chart([line, { id: "b", value: 90, onCross }]));
    await view.rerender(chart([{ ...line }, { id: "b", value: 90, onCross }]));
    expect(told).toEqual([]);
    await view.rerender(chart([{ ...line, value: 98 }]));
    await trade(99.2, 101);
    expect(told).toEqual([]);
    await trade(97);
    expect(told).toEqual(["down 98 at 97"]);
  });

  it("notices lines that were changed in place", async () => {
    const { told, onCross } = recorder();
    const lines: ReferenceLine[] = [{ id: "a", value: 100, onCross }];
    const view = await render(chart(lines));
    lines[0].value = 105;
    lines.push({ id: "b", value: 102, onCross });
    await view.rerender(chart([...lines]));
    await trade(103);
    expect(told).toEqual(["up 102 at 103"]);
    await trade(106);
    expect(told.slice(1)).toEqual(["up 105 at 106"]);
  });

  it("follows an id through a list that changes, also after the price crossed", async () => {
    const a = recorder();
    const b = recorder();
    const lineA = { id: "a", value: 100, onCross: a.onCross };
    const lineB = { id: "b", value: 200, onCross: b.onCross };
    const view = await render(chart([lineA, lineB]));
    await trade(100);
    await view.rerender(chart([lineB, lineA]));
    await trade(101);
    expect([a.told, b.told]).toEqual([["up 100 at 101"], []]);

    // The app hears of a crossing a moment later. By then the line has moved in the
    // list, or is gone.
    await tradeThen(99, () => view.rerender(chart([lineA, lineB])));
    expect([a.told.length, b.told.length]).toEqual([2, 0]);
    expect(await tradeThen(101, () => view.rerender(chart([lineB])))).toBe(1);
    expect([a.told.length, b.told.length]).toEqual([2, 0]);
  });

  it("says nothing about a line on its own once it is gone", async () => {
    const { told, onCross } = recorder();
    const view = await render(chart([{ id: "a", value: 100, onCross }]));
    expect(await tradeThen(101, () => view.rerender(chart([])))).toBe(1);
    await trade(99, 101);
    expect(told).toEqual([]);
  });

  it("ignores bands and series", async () => {
    const { told, onCross } = recorder();
    await render(chart([
      { valueFrom: 100, valueTo: 101, onCross },
      { series: [{ time: NOW - 10, value: 100 }], onCross },
      { from: NOW - 10, to: NOW, onCross },
    ]));
    // Through 0 too, where a line without a value would be.
    await trade(105, 95, -5);
    expect(told).toEqual([]);
  });

  it("compares with the feed it is given now", async () => {
    const { told, onCross } = recorder();
    const lines = [{ value: 100, onCross }];
    const old = value;
    const view = await render(chart(lines));
    value = makeMutable(500);
    await view.rerender(chart(lines));
    await act(async () => old.set(101));
    expect(told).toEqual([]);
    await trade(400, 90);
    expect(told).toEqual(["down 100 at 90"]);
  });
});

describe("a dragged line with onCross", () => {
  // The plot is 300 px high and shows 50 to 150.
  const yOf = (price: number) => (150 - price) * 3;
  type Handlers = {
    onTouchesDown: (event: object, manager: object) => void;
    onStart: (event: object) => void;
    onUpdate: (event: object) => void;
    onFinalize: () => void;
  };
  // The lines have no id: here mappers run between the writes of one touch, where the
  // drag looks as if another line had taken its place.
  const finger = () => mockDrag.gesture.handlers as unknown as Handlers;
  const hold = (from: number, to: number) => {
    const fail = jest.fn();
    const y = yOf(from);
    finger().onTouchesDown({ changedTouches: [{ x: 100, y }] }, { fail });
    expect(fail).not.toHaveBeenCalled();
    finger().onStart({ y });
    finger().onUpdate({ y: yOf(to) });
  };

  async function show(line: ReferenceLine) {
    const view = await render(chart([line], { insets: { top: 0, bottom: 0 }, xAxis: false }));
    await act(async () => {
      mockEngine.canvasWidth.set(400);
      mockEngine.canvasHeight.set(300);
      mockEngine.displayMin.set(50);
      mockEngine.displayMax.set(150);
      runMapperPass(2);
    });
    return view;
  }

  it("is quiet until it is dropped, then compares from there", async () => {
    const { told, onCross } = recorder();
    await show({ value: 110, draggable: true, snap: 1, onCross });
    await act(async () => hold(110, 90));
    expect(told).toEqual([]);
    await trade(80, 99);
    expect(told).toEqual([]);
    // Dropped below the price. The app keeps its own value: the line stays there.
    await act(async () => finger().onFinalize());
    await trade(98, 111);
    expect(told).toEqual([]);
    await trade(89);
    expect(told).toEqual(["down 90 at 89"]);
  });

  it("forgets what happened during the drag when dropped where it was", async () => {
    const { told, onCross } = recorder();
    await show({ value: 110, draggable: true, snap: 1, onCross });
    await trade(100);
    await act(async () => {
      hold(110, 90);
      finger().onUpdate({ y: yOf(110) });
      value.set(120);
      finger().onFinalize();
    });
    await trade(121);
    expect(told).toEqual([]);
    await trade(109);
    expect(told).toEqual(["down 110 at 109"]);
  });
});

describe("what it costs", () => {
  const listeners = () => {
    const add = jest.spyOn(value, "addListener");
    const remove = jest.spyOn(value, "removeListener");
    const ids = (spy: jest.SpyInstance) => spy.mock.calls.map(([id]) => id as number).filter((id) => id <= -3_000_000);
    return { added: () => ids(add), removed: () => ids(remove) };
  };

  it("is nothing without onCross", async () => {
    const plain = await render(chart([{ value: 100 }]));
    const mappers = mapperCount();
    const onPrice = mapperRunsDuring(() => value.set(101));
    await plain.unmount();
    value.set(99);

    const { added } = listeners();
    const view = await render(chart([{ value: 100 }]));
    expect(added()).toEqual([]);
    await view.rerender(chart([{ value: 100, onCross: () => {} }]));
    expect(added()).toHaveLength(1);
    // And with it: no worklet of the chart's more, none that runs for a crossing.
    expect(mapperCount()).toBe(mappers);
    expect(mapperRunsDuring(() => value.set(101))).toBe(onPrice);
  });

  it("is one listener for all lines, gone with the last of them and with the chart", async () => {
    const { added, removed } = listeners();
    const onCross = () => {};
    const view = await render(chart([{ value: 100, onCross }, { value: 101, onCross }]));
    await view.rerender(chart([{ value: 102, onCross }]));
    expect([added().length, removed().length]).toEqual([1, 0]);
    await view.rerender(chart([{ value: 102 }]));
    expect(removed()).toEqual(added());
    await view.rerender(chart([{ value: 102, onCross }]));
    await view.unmount();
    expect(removed()).toEqual(added());
    expect(added()).toHaveLength(2);
  });

  it("sends nothing to the UI thread when a render changes nothing", async () => {
    // The chart passes its lines on in any case; count what comes on top.
    const rerun = async (line: ReferenceLine) => {
      const view = await render(chart([{ ...line }]));
      let runs = 0;
      await act(async () => {
        runs = mapperRunsDuring(() => void view.rerender(chart([{ ...line }])));
      });
      await view.unmount();
      return runs;
    };
    const plain = await rerun({ value: 100 });
    expect(await rerun({ value: 100, onCross: () => {} })).toBe(plain);
  });
});

describe("adding the first line to a mounted chart", () => {
  const line = { id: "a", value: 100, draggable: true };
  const plotGestures = () => mockGesture.toGestureArray() as GestureType[];

  // Another number of gestures makes react-native-gesture-handler detach them all.
  it.each<[string, Partial<LiveChartProps>]>([
    ["", {}],
    [" that can be pressed", { onReferenceLinePress: () => {} }],
  ])("keeps the chart's gestures%s", async (_, props) => {
    mockGestureCounts.length = 0;
    const view = await render(chart([], props));
    await view.rerender(chart([line], props));
    await view.rerender(chart([{ ...line, draggable: false }], props));
    await view.rerender(chart([], props));
    expect(mockGestureCounts.length).toBeGreaterThan(3);
    expect(new Set(mockGestureCounts).size).toBe(1);
  });

  it("makes no touch wait until there is a line to grab", async () => {
    for (const lines of [[], [{ ...line, draggable: false }], [line]]) {
      const view = await render(chart(lines));
      mockGesture.prepare();
      // On web, one that starts disabled still begins, and holds up all that wait for it.
      const awaited = plotGestures().flatMap(({ config }) => (config.requireToFail ?? []) as GestureType[]);
      expect(awaited).toContain(mockDrag.gesture);
      expect(awaited.filter(({ config }) => config.enabled === false)).toEqual([]);
      const fail = jest.fn();
      (mockDrag.gesture.handlers.onTouchesDown as unknown as (event: object, manager: object) => void)(
        { changedTouches: [{ x: 100, y: 1 }] }, { fail },
      );
      expect(fail).toHaveBeenCalledTimes(1);
      await view.unmount();
    }
  });

  it("mounts none on a chart without the prop", async () => {
    await render(chart());
    expect(plotGestures()).not.toContain(mockDrag.gesture);
  });
});
