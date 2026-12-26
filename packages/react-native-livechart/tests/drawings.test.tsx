import { Skia } from "@shopify/react-native-skia";
import { act, render } from "@testing-library/react-native";
import React, { useState, type ReactElement, type ReactNode } from "react";
import type { ComposedGesture, GestureType } from "react-native-gesture-handler";
import { makeMutable, type SharedValue } from "react-native-reanimated";

import { FibonacciLevels, HorizontalLine, Measure, Rectangle, TrendLine } from "../src/components/Drawing";
import { MovingAverage } from "../src/components/Indicator";
import { Rsi } from "../src/components/IndicatorPanel";
import { LiveChart } from "../src/components/LiveChart";
import { LiveChartSeries } from "../src/components/LiveChartSeries";
import type { SingleEngineState } from "../src/core/useLiveChartEngine";
import type { ChartPadding } from "../src/draw/line";
import type { useCrosshair } from "../src/hooks/useCrosshair";
import type { useCrosshairSeries } from "../src/hooks/useCrosshairSeries";
import type { useDrawings, useDrawingTap } from "../src/hooks/useDrawings";
import type { usePanScroll } from "../src/hooks/usePanScroll";
import type { useReferenceDrag } from "../src/hooks/useReferenceDrag";
import type {
  CandlePoint, Drawing, LiveChartPoint, LiveChartProps, LiveChartSeriesProps, Marker, SeriesConfig,
} from "../src/types";
import { installMapperRegistry, mapperCount, mapperRunsDuring, runMapperPass } from "./support/mapperRuns";

let mockEngine: SingleEngineState;
jest.mock("../src/core/useLiveChartEngine", () => {
  const actual = jest.requireActual("../src/core/useLiveChartEngine");
  return {
    ...actual,
    useLiveChartEngine: (...args: unknown[]) => (mockEngine = actual.useLiveChartEngine(...args)),
  };
});
/** What each hook last returned to the chart, by its name. */
const mockHooks: Record<string, unknown> = {};
let mockPadding: ChartPadding;
jest.mock("../src/hooks/useDrawings", () => {
  const actual = jest.requireActual("../src/hooks/useDrawings");
  return {
    ...actual,
    useDrawings: (engine: unknown, padding: ChartPadding, ...rest: unknown[]) => {
      mockPadding = padding;
      return (mockHooks.drawings = actual.useDrawings(engine, padding, ...rest));
    },
    useDrawingTap: (...args: unknown[]) => (mockHooks.tap = actual.useDrawingTap(...args)),
  };
});
jest.mock("../src/hooks/useCrosshair", () => {
  const actual = jest.requireActual("../src/hooks/useCrosshair");
  return { ...actual, useCrosshair: (...args: unknown[]) => (mockHooks.crosshair = actual.useCrosshair(...args)) };
});
jest.mock("../src/core/useLiveChartSeriesEngine", () => {
  const actual = jest.requireActual("../src/core/useLiveChartSeriesEngine");
  return {
    ...actual,
    useLiveChartSeriesEngine: (...args: unknown[]) => (mockEngine = actual.useLiveChartSeriesEngine(...args)),
  };
});
jest.mock("../src/hooks/useCrosshairSeries", () => {
  const actual = jest.requireActual("../src/hooks/useCrosshairSeries");
  return {
    ...actual,
    useCrosshairSeries: (...args: unknown[]) => (mockHooks.crosshair = actual.useCrosshairSeries(...args)),
  };
});
jest.mock("../src/hooks/useYAxisScaleGesture", () => {
  const actual = jest.requireActual("../src/hooks/useYAxisScaleGesture");
  return {
    ...actual,
    useYAxisScaleGesture: (input: object) => {
      mockHooks.axis = input;
      return actual.useYAxisScaleGesture(input);
    },
  };
});
jest.mock("../src/hooks/usePanScroll", () => {
  const actual = jest.requireActual("../src/hooks/usePanScroll");
  return { ...actual, usePanScroll: (...args: unknown[]) => (mockHooks.scroll = actual.usePanScroll(...args)) };
});
jest.mock("../src/hooks/useReferenceDrag", () => {
  const actual = jest.requireActual("../src/hooks/useReferenceDrag");
  return { ...actual, useReferenceDrag: (...args: unknown[]) => (mockHooks.lines = actual.useReferenceDrag(...args)) };
});
let mockGesture: GestureType | ComposedGesture;
let mockOnGesture = (_: GestureType | ComposedGesture) => {};
jest.mock("react-native-gesture-handler", () => ({
  ...jest.requireActual("react-native-gesture-handler"),
  GestureDetector: ({ gesture, children }: { gesture: GestureType; children: ReactNode }) => {
    mockGesture = gesture;
    mockOnGesture(gesture);
    return children;
  },
}));
installMapperRegistry();

// Paths that remember what was put in them, as text: "M10,20 L30,40".
(Skia.PathBuilder.Make as jest.Mock).mockImplementation(() => {
  let ops: string[] = [];
  const add = (name: string) => (...args: unknown[]) => {
    ops.push(name + args.map((n) => (typeof n === "number" ? Math.round(n * 100) / 100 : "?")).join(","));
  };
  const noop = () => {};
  return new Proxy(
    {
      moveTo: add("M"), lineTo: add("L"), addCircle: add("O"),
      detach: () => {
        const path = { ops: ops.join(" ") };
        ops = [];
        return path;
      },
    } as Record<string, unknown>,
    { get: (target, name) => target[name as string] ?? noop },
  );
});

const COLOR = "#abcdef";
const NOW = 1_700_000_000;
const at = (time: number, value: number): LiveChartPoint => ({ time: NOW + time, value });
const close = (drawing: Drawing) => ({
  from: { time: expect.closeTo(drawing.from.time, 4), value: expect.closeTo(drawing.from.value, 4) },
  to: { time: expect.closeTo(drawing.to.time, 4), value: expect.closeTo(drawing.to.value, 4) },
});
const LINE: Drawing = { from: at(-60, 120), to: at(-20, 180) };

type Touch = { x: number; y: number };
interface PanHandlers {
  onTouchesDown: (event: object, manager: object) => void;
  onTouchesMove: (event: object, manager: object) => void;
  onStart: (event: Touch) => void;
  onUpdate: (event: Touch) => void;
  onFinalize: (event: object, success: boolean) => void;
}
const drawings = () => mockHooks.drawings as ReturnType<typeof useDrawings>;
const handlers = () => drawings().gesture!.handlers as unknown as PanHandlers;

/** The chart's 100 s window ends at NOW and its prices run from 100 to 200. */
const data = makeMutable([at(-90, 110), at(-10, 150)]);
const value = makeMutable(150);
const chart = (children: ReactNode, props: Partial<LiveChartProps> = {}) => (
  <LiveChart data={data} value={value} timeWindow={100} nowOverride={NOW} {...props}>
    {children}
  </LiveChart>
);
async function layOut(isLog = false) {
  await act(async () => {
    mockEngine.canvasWidth.set(400);
    mockEngine.canvasHeight.set(300);
    mockEngine.timestamp.set(NOW);
    mockEngine.displayWindow.set(100);
    mockEngine.displayMin.set(100);
    mockEngine.displayMax.set(200);
    runMapperPass(2);
  });
  expect(mockEngine.isLog ?? false).toBe(isLog);
}
async function show(element: ReactElement, isLog?: boolean) {
  const view = await render(element);
  await layOut(isLog);
  return view;
}
type View = Awaited<ReturnType<typeof show>>;

/** Where a point is on the canvas, worked out apart from the library. */
function place({ time, value: price }: LiveChartPoint, isLog = false): Touch {
  const { left, right, top, bottom } = mockPadding;
  const down = isLog ? Math.log(200 / price) / Math.log(2) : (200 - price) / 100;
  return { x: left + ((time - NOW + 100) / 100) * (400 - left - right), y: top + down * (300 - top - bottom) };
}
const beside = (point: LiveChartPoint, dx: number, dy: number) => {
  const { x, y } = place(point);
  return { x: x + dx, y: y + dy };
};
const plain = ({ x, y }: Touch) => `${Math.round(x * 100) / 100},${Math.round(y * 100) / 100}`;
const segment = (from: Touch, to: Touch) => `M${plain(from)} L${plain(to)}`;
const segmentOf = ({ from, to }: Drawing) => segment(place(from), place(to));
const circles = ({ from, to }: Drawing) => `O${plain(place(from))},5 O${plain(place(to))},5`;
/** The drawing's paths, bottom first. */
const drawn = (view: View) =>
  view.container
    .queryAll(({ props }) => props.path !== undefined && props.color === COLOR)
    .map(({ props }) => (props.path as { get: () => { ops: string } }).get().ops);

const manager = () => ({ activate: jest.fn(), fail: jest.fn() });
function press(touch: Touch, fingers = 1) {
  const state = manager();
  handlers().onTouchesDown({ changedTouches: [touch], allTouches: [touch], numberOfTouches: fingers }, state);
  return state;
}
/** Down, past the activation distance, along `path`, still held. */
function hold(...path: Touch[]) {
  const [down, ...moves] = path;
  expect(press(down).fail).not.toHaveBeenCalled();
  const state = manager();
  handlers().onTouchesMove({ allTouches: [moves[0]], numberOfTouches: 1 }, state);
  if (state.activate.mock.calls.length === 0) return false;
  handlers().onStart(down);
  for (const touch of moves) handlers().onUpdate(touch);
  runMapperPass(1);
  return true;
}
function lift() {
  handlers().onFinalize({}, true);
  runMapperPass(1);
}
const tapHandlers = () =>
  (mockHooks.tap as ReturnType<typeof useDrawingTap>)!.handlers as unknown as {
    onTouchesDown: (event: object, manager: object) => void;
    onEnd: (event: object, success: boolean) => void;
  };
/** Whether the tap waits for the finger to lift. If not, the touch is the chart's. */
function touchDown(touch: Touch, fingers = 1) {
  const state = manager();
  press(touch, fingers);
  tapHandlers().onTouchesDown({ allTouches: [touch], numberOfTouches: fingers }, state);
  return state.fail.mock.calls.length === 0;
}
/** Down and up again. The pan never started, so it ends as failed, ahead of the tap. */
async function tap(touch: Touch) {
  await act(async () => {
    const isTap = touchDown(touch);
    handlers().onFinalize({}, false);
    if (isTap) tapHandlers().onEnd(touch, true);
    runMapperPass(1);
  });
}
async function dragFinger(...path: Touch[]) {
  await act(async () => {
    hold(...path);
    lift();
  });
}

// `scheduleOnRN` is a microtask here.
beforeEach(() => jest.useFakeTimers({ doNotFake: ["queueMicrotask"] }));
afterEach(async () => {
  await act(async () => jest.runOnlyPendingTimers());
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("a fixed drawing", () => {
  it("follows scroll, zoom and range changes, and is cut off at the plot's edges", async () => {
    const view = await show(chart(<TrendLine {...LINE} color={COLOR} />));
    expect(drawn(view)).toEqual([segmentOf(LINE)]);
    const y = [place(LINE.from).y, place(LINE.to).y];
    await act(async () => mockEngine.timestamp.set(NOW + 10));
    const shift = 10;
    const moved = (point: LiveChartPoint) => ({ ...point, time: point.time - shift });
    expect(drawn(view)).toEqual([segmentOf({ from: moved(LINE.from), to: moved(LINE.to) })]);
    await act(async () => mockEngine.timestamp.set(NOW - 40));
    // The live edge is at -40 s: halfway along the line.
    const middle = { x: 400 - mockPadding.right, y: (y[0] + y[1]) / 2 };
    expect(drawn(view)[0]).toContain(`L${plain(middle)}`);
    await act(async () => mockEngine.timestamp.set(NOW + 1000));
    expect(drawn(view)).toEqual([""]);
    await act(async () => {
      mockEngine.timestamp.set(NOW);
      mockEngine.displayMax.set(150);
    });
    expect(drawn(view)[0]).toContain(`,${mockPadding.top}`);
  });

  it("starts in the future, extends to the edges and dashes", async () => {
    const future = { from: at(-20, 150), to: at(80, 150) };
    const { left, right } = await show(chart(<TrendLine {...future} color={COLOR} extend="both" />)).then((view) => {
      expect(drawn(view)).toEqual([
        segment({ x: mockPadding.left, y: place(future.from).y }, { x: 400 - mockPadding.right, y: place(future.from).y }),
      ]);
      return mockPadding;
    });
    expect(left + right).toBeLessThan(400);
    const view = await show(chart(<TrendLine {...future} color={COLOR} intervals={[4, 2]} />));
    expect(view.container.queryAll(({ props }) => String(props.intervals) === "4,2")).toHaveLength(1);
  });

  it("lets every touch through", async () => {
    await show(chart(<TrendLine {...LINE} />));
    const { x, y } = place(LINE.to);
    expect(press({ x, y }).fail).toHaveBeenCalledTimes(1);
    expect(drawings().hitTest(x, y)).toBe(false);
    await show(chart(<TrendLine {...LINE} onChange={() => {}} />));
    expect(press({ x, y }).fail).not.toHaveBeenCalled();
  });

  it("never swaps the chart's gestures once mounted", async () => {
    const counts = new Set<number>();
    mockOnGesture = (gesture) => counts.add(gesture.toGestureArray().length);
    const view = await show(chart(<TrendLine {...LINE} onChange={() => {}} />));
    const press = () => {};
    await view.rerender(chart(<TrendLine {...LINE} onChange={() => {}} onPress={press} selected onDeselect={press} />));
    await view.rerender(chart(<TrendLine {...LINE} onPress={press} />));
    await view.rerender(chart(<TrendLine {...LINE} />));
    await view.rerender(chart(<MovingAverage />));
    mockOnGesture = () => {};
    // Changing their number makes the gesture handler drop and attach them all.
    expect(counts.size).toBe(1);
  });

  it("costs charts without drawings nothing", async () => {
    const price = <MovingAverage />;
    const run = () => mapperRunsDuring(() => mockEngine.timestamp.set(NOW + 1));
    const plain = await show(chart(price));
    const before = [mapperCount(), run()];
    await plain.unmount();
    await show(chart(<>{price}<TrendLine {...LINE} /></>));
    // Placing the line, its path, and the clip that only follows the chart's size.
    expect([mapperCount() - before[0], run() - before[1]]).toEqual([3, 2]);
    await show(chart(null));
    expect(drawings().gesture).toBeNull();
  });

  it("must be inside a chart", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    await expect(render(<TrendLine {...LINE} />)).rejects.toThrow("inside a LiveChart");
    error.mockRestore();
  });
});

describe("Fibonacci levels", () => {
  it("draws a labelled line per level between the two times", async () => {
    const view = await show(
      chart(<FibonacciLevels {...LINE} color={COLOR} levels={[0, 0.618]} />, { formatValue: (v) => v.toFixed(1) }),
    );
    // 0 at the end of the move, and 0.618 of the way back to its start.
    const line = (price: number) => segment(place({ ...LINE.from, value: price }), place({ ...LINE.to, value: price }));
    expect(drawn(view)).toEqual([`${line(180)} ${line(180 - 60 * 0.618)}`, segmentOf(LINE)]);
    const canvas = { drawText: jest.fn() };
    (Skia.PictureRecorder as unknown as jest.Mock).mockImplementation(() => ({
      beginRecording: () => canvas,
      finishRecordingAsPicture: () => ({}),
    }));
    await show(
      chart(<FibonacciLevels {...LINE} levels={[0, 0.618]} />, { formatValue: (v) => v.toFixed(1), yAxis: false }),
    );
    const texts = canvas.drawText.mock.calls.map(([text]) => text);
    expect(texts).toEqual(expect.arrayContaining(["0% (180.0)", "61.8% (142.9)"]));
  });

  it("moves as a whole by one of its levels", async () => {
    const onChange = jest.fn();
    await show(chart(<FibonacciLevels {...LINE} onChange={onChange} extend="right" />));
    // On the 50% line, right of the drawing's own end.
    const grab = place(at(-5, 150));
    await dragFinger(grab, { x: grab.x, y: place(at(0, 160)).y });
    expect(onChange.mock.calls).toEqual([[close({ from: at(-60, 130), to: at(-20, 190) })]]);
  });
});

/** An app that stores what it is given. */
function Editable({ initial, seen, props }: {
  initial?: Drawing; seen?: jest.Mock; props?: Partial<LiveChartProps>;
}) {
  const [trend, setTrend] = useState(initial);
  const change = (drawing: Drawing) => {
    seen?.(drawing);
    setTrend(drawing);
  };
  return chart(<TrendLine from={trend?.from} to={trend?.to} onChange={change} color={COLOR} />, props);
}

describe("moving a drawing", () => {
  const target = at(-40, 150);

  it("draws under the finger, then reports once and keeps the result", async () => {
    const seen = jest.fn();
    const view = await show(<Editable initial={LINE} seen={seen} />);
    const moved = { from: LINE.from, to: target };
    await act(async () => { hold(place(LINE.to), place(at(-30, 160)), place(target)); });
    // Without a render: the app has not heard of it yet.
    expect(seen).not.toHaveBeenCalled();
    expect(drawn(view)).toEqual([segmentOf(moved), circles(moved)]);
    // Every path published from here on: the old line must not flash up in between.
    const shown: string[] = [];
    const [path] = view.container
      .queryAll(({ props }) => props.path !== undefined && props.color === COLOR)
      .map(({ props }) => props.path as SharedValue<{ ops: string }>);
    path.addListener(-1, ({ ops }) => shown.push(ops));
    await act(async () => lift());
    path.removeListener(-1);
    expect(shown.length).toBeGreaterThan(0);
    expect(new Set(shown)).toEqual(new Set([segmentOf(moved)]));
    expect(seen.mock.calls).toEqual([[close(moved)]]);
    expect(drawn(view)).toEqual([segmentOf(moved), circles(moved)]);
    // Settled on the app's own ends, long before the wait for an answer is over.
    expect(drawings().layer.drag.get()).toBeNull();
    await act(async () => jest.advanceTimersByTime(1000));
    expect(drawn(view)[0]).toBe(segmentOf(moved));
  });

  it("moves all of it by its line", async () => {
    const seen = jest.fn();
    await show(<Editable initial={LINE} seen={seen} />);
    await dragFinger(place(at(-40, 150)), place(at(-50, 140)));
    expect(seen.mock.calls).toEqual([[close({ from: at(-70, 110), to: at(-30, 170) })]]);
  });

  it("returns to its props when the app keeps the old ends", async () => {
    const view = await show(chart(<TrendLine {...LINE} onChange={() => {}} color={COLOR} />));
    await dragFinger(place(LINE.to), place(target));
    // Held where it was dropped until the app had time to answer.
    expect(drawn(view)[0]).toBe(segmentOf({ from: LINE.from, to: target }));
    await act(async () => jest.advanceTimersByTime(200));
    expect(drawn(view)[0]).toBe(segmentOf(LINE));
  });

  it("keeps a second drop in place when the wait for the first runs out", async () => {
    const view = await show(<Editable initial={LINE} />);
    await dragFinger(place(LINE.to), place(target));
    const second = { from: LINE.from, to: at(-30, 170) };
    await act(async () => {
      hold(place(target), place(second.to));
      // The app hears of this one only after the first one's timer has fired.
      drawings().gesture!.handlers.onFinalize!({} as never, true);
      jest.advanceTimersByTime(100);
      runMapperPass(1);
      expect(drawn(view)[0]).toBe(segmentOf(second));
    });
    expect(drawn(view)[0]).toBe(segmentOf(second));
    expect(drawings().layer.drag.get()).toBeNull();
  });

  it("stays under a resting finger while the chart scrolls on", async () => {
    const seen = jest.fn();
    await show(<Editable initial={LINE} seen={seen} />);
    await act(async () => {
      hold(place(LINE.to), place(target));
      mockEngine.timestamp.set(NOW + 10);
      lift();
    });
    expect(seen.mock.calls).toEqual([[close({ from: LINE.from, to: at(-30, 150) })]]);
  });

  it("stops at the edges of the price plot, above panels and beside the axis", async () => {
    const seen = jest.fn();
    await show(chart(<><TrendLine {...LINE} onChange={seen} /><Rsi height={80} /></>));
    // The plot ends above the panel, whose padding `place` knows about.
    expect(mockPadding.bottom).toBeGreaterThan(80);
    await dragFinger(place(LINE.to), { x: 395, y: 299 });
    expect(seen.mock.calls).toEqual([[close({ from: LINE.from, to: at(0, 100) })]]);
  });

  it("gives back the value under the finger on a log axis", async () => {
    const seen = jest.fn();
    await show(<Editable initial={LINE} seen={seen} props={{ priceScale: "logarithmic" }} />, true);
    await dragFinger(place(LINE.to, true), place(target, true));
    expect(seen.mock.calls).toEqual([[close({ from: LINE.from, to: target })]]);
  });

  it("keeps to real times when closed hours are taken off the axis", async () => {
    const seen = jest.fn();
    const closedHours = [{ from: NOW - 5000, to: NOW - 45 }];
    const from = { time: NOW - 5010, value: 120 };
    await show(<Editable initial={{ from, to: LINE.to }} seen={seen} props={{ closedHours }} />);
    const chartNow = NOW - 4955;
    await act(async () => mockEngine.timestamp.set(chartNow));
    // Its first end is 55 s of trading before now.
    await dragFinger(place(at(-55, 120)), place(at(-65, 140)));
    expect(seen.mock.calls).toEqual([
      [close({ from: { time: NOW - 5020, value: 140 }, to: LINE.to })],
    ]);
  });

  it("does nothing on a tap, and leaves other touches to the chart", async () => {
    const seen = jest.fn();
    const view = await show(<Editable initial={LINE} seen={seen} />);
    await act(async () => {
      expect(hold(place(LINE.to), beside(LINE.to, 2, 2))).toBe(false);
      expect(drawings().hitTest(0, 0)).toBe(true);
      lift();
    });
    expect(drawings().hitTest(0, 0)).toBe(false);
    expect(seen).not.toHaveBeenCalled();
    expect(drawn(view)[0]).toBe(segmentOf(LINE));
    const elsewhere = place(at(-80, 190));
    expect(press(elsewhere).fail).toHaveBeenCalled();
    expect(drawings().hitTest(elsewhere.x, elsewhere.y)).toBe(false);
  });

  it("lets go when the drawing is removed under the finger", async () => {
    const onChange = jest.fn();
    const other = { from: at(-90, 190), to: at(-80, 190) };
    const rest = <TrendLine key="other" {...other} onChange={() => {}} />;
    const view = await show(chart([<TrendLine key="held" {...LINE} onChange={onChange} />, rest]));
    await act(async () => { hold(place(LINE.to), place(target)); });
    await view.rerender(chart([rest]));
    expect(drawings().grab.get()).toBeNull();
    expect(drawings().layer.drag.get()).toBeNull();
    await act(async () => lift());
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<LiveChartProps>]>([
    ["static", { static: true }],
    ["sleeping", { paused: true, autoSleep: true }],
  ])("works on a %s chart", async (_, props) => {
    const seen = jest.fn();
    // Within the prices, which a static chart fits by itself.
    const inside = { from: at(-60, 120), to: at(-20, 140) };
    const view = await render(<Editable initial={inside} seen={seen} props={props} />);
    const sized = view.container.queryAll(({ props: { onLayout } }) => onLayout !== undefined);
    await act(async () => {
      for (const { props: node } of sized) {
        node.onLayout({ nativeEvent: { layout: { width: 400, height: 300 } } });
      }
      runMapperPass(2);
    });
    if (!props.static) await layOut();
    const before = drawn(view)[0];
    expect(before).toMatch(/^M.* L/);
    const [x, y] = before.split("L")[1].split(",").map(Number);
    const time = mockEngine.timestamp.get();
    await act(async () => { hold({ x, y }, { x: x - 30, y: y + 20 }); });
    expect(drawn(view)[0]).toBe(`${before.split("L")[0]}L${plain({ x: x - 30, y: y + 20 })}`);
    await act(async () => lift());
    expect(seen).toHaveBeenCalledTimes(1);
    expect(mockEngine.timestamp.get()).toBe(time);
  });
});

describe("picking a drawing", () => {
  const target = at(-40, 150);
  /** Lines "a" and "b" that can be selected, locked and removed as in an app. */
  function Pickable({ lines, props, ...style }: {
    lines: Record<string, Drawing>; props?: Partial<LiveChartProps>; isLocked?: boolean; seen: jest.Mock;
  }) {
    const { seen, isLocked } = style;
    const [selected, setSelected] = useState<string | null>(null);
    const select = (id: string | null) => {
      seen(id);
      setSelected(id);
    };
    return chart(
      Object.entries(lines).map(([id, line]) => (
        <TrendLine
          key={id} {...line} color={COLOR}
          selected={selected === id} onPress={() => select(id)} onDeselect={() => select(null)}
          onChange={isLocked ? undefined : (moved) => seen(id, moved)}
        />
      )),
      props,
    );
  }
  const HIGH: Drawing = { from: at(-90, 190), to: at(-50, 190) };
  const lines = { a: LINE, b: HIGH };
  const empty = place;

  it("tells which one was tapped, shows it, and hears of a tap on nothing", async () => {
    const seen = jest.fn();
    const view = await show(<Pickable lines={lines} seen={seen} />);
    const shown = drawn(view);
    const nothing = empty(at(-80, 110));
    // Nothing is selected: the tap is the chart's.
    expect(touchDown(nothing)).toBe(false);
    await tap(place(at(-40, 150)));
    expect(seen.mock.calls).toEqual([["a"]]);
    // Larger, filled handles.
    expect(drawn(view)[0]).toBe(shown[0]);
    expect(drawn(view)[1]).toBe(circles(LINE).replaceAll(",5", ",7"));
    await tap(beside(HIGH.to, 0, 18));
    expect(seen).toHaveBeenLastCalledWith("b");
    await tap(nothing);
    expect(seen.mock.calls).toEqual([["a"], ["b"], [null]]);
    expect(drawn(view)).toEqual(shown);
    expect(touchDown(nothing)).toBe(false);
  });

  it("moves nothing when the finger shakes, and is no tap once it drags", async () => {
    const seen = jest.fn();
    const view = await show(<Pickable lines={{ a: LINE }} seen={seen} />);
    const before = drawn(view);
    await act(async () => {
      // Enough to move a drawing that can't be tapped.
      expect(hold(place(LINE.to), beside(LINE.to, 5, 0))).toBe(false);
      lift();
    });
    expect(drawn(view)).toEqual(before);
    await dragFinger(place(LINE.to), place(target));
    expect(seen.mock.calls).toEqual([["a", close({ from: LINE.from, to: target })]]);
  });

  it("can be tapped but not moved without onChange, and holds nothing up", async () => {
    const seen = jest.fn();
    await show(<Pickable lines={{ a: LINE }} seen={seen} isLocked props={{ timeScroll: true, scrub: true }} />);
    const { x, y } = place(LINE.to);
    // Scrolling and holding to read go on as if it were not there.
    expect(press({ x, y }).fail).toHaveBeenCalled();
    expect(drawings().hitTest(x, y)).toBe(false);
    expect(drawings().isEditable).toBe(false);
    await tap({ x, y });
    expect(seen.mock.calls).toEqual([["a"]]);
    expect(press({ x, y }).fail).toHaveBeenCalled();
  });

  it("stops the drag when it is locked under the finger, and reports nothing", async () => {
    const onChange = jest.fn();
    const onPress = () => {};
    const view = await show(chart(<TrendLine {...LINE} onPress={onPress} onChange={onChange} color={COLOR} />));
    await act(async () => { hold(place(LINE.to), place(target)); });
    expect(drawn(view)[0]).toBe(segmentOf({ from: LINE.from, to: target }));
    await view.rerender(chart(<TrendLine {...LINE} onPress={onPress} color={COLOR} />));
    await act(async () => {
      runMapperPass(1);
      handlers().onUpdate(place(at(-30, 160)));
      runMapperPass(1);
    });
    expect(drawn(view)[0]).toBe(segmentOf(LINE));
    await act(async () => lift());
    expect(onChange).not.toHaveBeenCalled();
    expect(drawings().layer.drag.get()).toBeNull();
  });

  it("does not go back for a moment when the app locks it as it is dropped", async () => {
    const Once = () => {
      const [line, setLine] = useState<Drawing>();
      const store = (next: Drawing) => setLine(next);
      return chart(
        <TrendLine {...(line ?? LINE)} onChange={line ? undefined : store} onPress={() => {}} color={COLOR} />,
      );
    };
    const view = await show(<Once />);
    await act(async () => { hold(place(LINE.to), place(target)); });
    const shown: string[] = [];
    const path = view.container
      .queryAll(({ props }) => props.path !== undefined && props.color === COLOR)[0].props.path as SharedValue<{ ops: string }>;
    path.addListener(-1, ({ ops }) => shown.push(ops));
    await act(async () => lift());
    await act(async () => jest.advanceTimersByTime(200));
    path.removeListener(-1);
    expect(new Set(shown)).toEqual(new Set([segmentOf({ from: LINE.from, to: target })]));
    expect(drawings().layer.drag.get()).toBeNull();
  });

  it("goes on dragging when the selection changes", async () => {
    const seen = jest.fn();
    const line = (selected: boolean) =>
      chart(<TrendLine {...LINE} color={COLOR} onChange={seen} onPress={() => {}} selected={selected} onDeselect={() => {}} />);
    const view = await show(line(false));
    await act(async () => { hold(place(LINE.to), place(target)); });
    await view.rerender(line(true));
    await act(async () => { runMapperPass(1); });
    expect(drawn(view)[0]).toBe(segmentOf({ from: LINE.from, to: target }));
    await act(async () => lift());
    expect(seen.mock.calls).toEqual([[close({ from: LINE.from, to: target })]]);
  });

  it("forgets a tap on a drawing that is gone when the app hears of it", async () => {
    const onPress = jest.fn();
    const view = await show(chart(<TrendLine {...LINE} onPress={onPress} />));
    const { emitTap, tapTarget } = drawings();
    const { x, y } = place(LINE.to);
    const id = tapTarget(x, y)!;
    await view.rerender(chart(<MovingAverage />));
    await act(async () => emitTap(id));
    expect(onPress).not.toHaveBeenCalled();
    expect(tapTarget(x, y)).toBeNull();
  });

  it("leaves taps alone while another drawing waits to be drawn", async () => {
    const onPress = jest.fn();
    await show(chart(<><TrendLine {...LINE} onPress={onPress} selected onDeselect={onPress} /><TrendLine onChange={() => {}} /></>));
    await tap(place(LINE.to));
    await tap(place(at(-80, 110)));
    expect(onPress).not.toHaveBeenCalled();
  });

  it("leaves a second finger to the pinch", async () => {
    await show(chart(<TrendLine {...LINE} onPress={() => {}} />));
    expect(touchDown(place(LINE.to))).toBe(true);
    expect(touchDown(place(LINE.to), 2)).toBe(false);
  });

  it.each<[string, ReactElement, (view: View) => unknown[]]>([
    ["HorizontalLine", <HorizontalLine key="a" value={150} color={COLOR} selected />, (view) => drawn(view)],
    ["Rectangle", <Rectangle key="a" {...LINE} color={COLOR} selected />, (view) => drawn(view)],
    ["FibonacciLevels", <FibonacciLevels key="a" {...LINE} color={COLOR} selected />, (view) => drawn(view)],
  ])("shows a selected %s that is locked", async (_, tool, paths) => {
    const view = await show(chart(tool));
    expect(paths(view).at(-1)).toMatch(/^O.*,7/);
    await view.rerender(chart(React.cloneElement(tool, { selected: false } as object)));
    await act(async () => { runMapperPass(1); });
    expect(paths(view).join()).not.toContain("O");
  });

  it("picks every kind of drawing", async () => {
    const onPress = jest.fn();
    const spot = place(at(-20, 150));
    for (const tool of [
      <HorizontalLine key="a" value={150} onPress={onPress} />,
      <Rectangle key="b" {...LINE} onPress={onPress} />,
      <Measure key="c" {...LINE} onPress={onPress} />,
      <FibonacciLevels key="d" {...LINE} onPress={onPress} />,
    ]) {
      onPress.mockClear();
      await show(chart(tool));
      await tap(spot);
      expect(onPress).toHaveBeenCalledTimes(1);
    }
  });
});

describe("snapping", () => {
  const candle = (time: number, [open, high, low, close]: number[]): CandlePoint => ({ time: NOW + time, open, high, low, close });
  const candles = makeMutable([candle(-90, [110, 130.123456789, 105, 120]), candle(-50, [150, 170.3, 140, 160])]);
  const liveCandle = makeMutable<CandlePoint | null>(candle(-10, [160, 190.7, 155, 180]));
  const props: Partial<LiveChartProps> = { mode: "candle", candles, liveCandle, candleWidth: 10 };
  const LOW: LiveChartPoint = { time: NOW - 85, value: 130.123456789 };
  const HIGH: LiveChartPoint = { time: NOW - 5, value: 190.7 };
  const near = (point: LiveChartPoint, dx = 4, dy = -6) => beside(point, dx, dy);

  it("draws a line from one candle's high to the live one's, exactly", async () => {
    const seen = jest.fn();
    const view = await show(chart(<TrendLine onChange={seen} snap color={COLOR} />, props));
    await act(async () => { hold(near(LOW), place(at(-50, 115)), near(HIGH)); });
    // Shown where it will be dropped.
    expect(drawn(view)[0]).toBe(segmentOf({ from: LOW, to: HIGH }));
    await act(async () => lift());
    expect(seen.mock.calls).toEqual([[{ from: LOW, to: HIGH }]]);
  });

  it("jumps with an end, not with the whole line, and only with snap", async () => {
    const seen = jest.fn();
    const line = (snap: boolean) => chart(<TrendLine {...LINE} onChange={seen} snap={snap} />, props);
    const view = await show(line(true));
    await dragFinger(place(LINE.to), near(HIGH));
    expect(seen).toHaveBeenLastCalledWith({ from: LINE.from, to: HIGH });
    const shift = { from: at(-65, 122), to: at(-25, 182) };
    await dragFinger(place(at(-40, 150)), place(at(-45, 152)));
    expect(seen).toHaveBeenLastCalledWith(close(shift));
    await view.rerender(line(false));
    await dragFinger(place(LINE.to), place(at(-6, 189)));
    expect(seen).toHaveBeenLastCalledWith(close({ from: LINE.from, to: at(-6, 189) }));
  });

  it("gives a box's corner its time and price, and a level its price", async () => {
    const seen = jest.fn();
    const view = await show(chart(<Rectangle {...LINE} onChange={seen} snap />, props));
    // The time of `from` and the price of `to`.
    await dragFinger(place({ ...LINE.from, value: 180 }), near({ time: NOW - 45, value: 170.3 }));
    expect(seen).toHaveBeenLastCalledWith({ from: { time: NOW - 45, value: 120 }, to: { ...LINE.to, value: 170.3 } });
    await view.rerender(chart(<HorizontalLine value={150} onChange={seen} snap />, props));
    await dragFinger(place(at(-70, 150)), near(HIGH));
    expect(seen).toHaveBeenLastCalledWith(190.7);
  });

  it("jumps to the points of a line chart, on a log axis too", async () => {
    const seen = jest.fn();
    await show(chart(<TrendLine onChange={seen} snap />, { priceScale: "logarithmic" }), true);
    const [first, last] = data.get();
    const { x, y } = place(first, true);
    await dragFinger({ x: x + 5, y: y + 5 }, place(at(-50, 160), true), place(last, true));
    expect(seen.mock.calls).toEqual([[{ from: first, to: last }]]);
  });

  it.each(["line", "candle"] as const)("gives real times beside closed hours on a %s chart", async (mode) => {
    const seen = jest.fn();
    // 55 s of trading before NOW. The price before that is from 10 s before the close.
    const closedHours = [{ from: NOW - 5000, to: NOW - 45 }];
    const before = { time: NOW - 5010, value: 140 };
    const feed: Partial<LiveChartProps> = {
      data: makeMutable([before, at(-10, 150)]),
      mode, candleWidth: 4,
      candles: makeMutable([{ time: NOW - 5012, open: 140, high: 140, low: 140, close: 140 }]),
      liveCandle: makeMutable<CandlePoint | null>(candle(-12, [150, 150, 150, 150])),
    };
    await show(chart(<TrendLine onChange={seen} snap />, { ...feed, closedHours }));
    await act(async () => mockEngine.timestamp.set(NOW - 4955));
    // 10 s before the close is 55 s before NOW in trading time.
    await dragFinger(near(at(-55, 140)), near(at(-10, 150)));
    expect(seen.mock.calls).toEqual([[{ from: before, to: at(-10, 150) }]]);
  });

  it("draws nothing while the end stays on its price", async () => {
    const seen = jest.fn();
    await show(chart(<TrendLine {...LINE} onChange={seen} snap />, props));
    const draws = jest.fn();
    drawings().layer.drag.addListener(-1, draws);
    await act(async () => { hold(place(LINE.to), near(HIGH), near(HIGH, 3), near(HIGH, 2, 5), near(HIGH, -3)); });
    // Off the old end, then onto the price.
    expect(draws).toHaveBeenCalledTimes(2);
    await act(async () => { handlers().onUpdate(place(at(-5, 120))); });
    expect(draws).toHaveBeenCalledTimes(3);
    drawings().layer.drag.removeListener(-1);
    await act(async () => lift());
    expect(seen.mock.calls).toEqual([[close({ from: LINE.from, to: at(-5, 120) })]]);
  });

  it("keeps waiting after a slip between two candles", async () => {
    const seen = jest.fn();
    await show(chart(<TrendLine onChange={seen} snap />, { ...props, candleWidth: 40 }));
    // The candles meet at -50 s; their highs are far apart.
    await act(async () => mockEngine.displayMax.set(400));
    const y = (price: number) => mockPadding.top + ((400 - price) / 300) * (300 - mockPadding.top - mockPadding.bottom);
    const { x } = place(at(-50, 0));
    await dragFinger({ x: x - 3, y: y(140) }, { x: x + 3, y: y(140) });
    expect(seen).not.toHaveBeenCalled();
    expect(press({ x, y: y(140) }).fail).not.toHaveBeenCalled();
  });
});

describe("drawing a new one", () => {
  const start = at(-70, 130);
  const end = at(-10, 190);

  it("sets both ends with one drag, shown live", async () => {
    const seen = jest.fn();
    const view = await show(<Editable seen={seen} />);
    expect(drawn(view)).toEqual(["", ""]);
    await act(async () => { hold(place(start), place(at(-40, 150)), place(end)); });
    expect(drawn(view)[0]).toBe(segmentOf({ from: start, to: end }));
    expect(seen).not.toHaveBeenCalled();
    await act(async () => lift());
    expect(seen.mock.calls).toEqual([[close({ from: start, to: end })]]);
    // Drawn: the next drag elsewhere is the chart's again.
    expect(press(place(at(-80, 190))).fail).toHaveBeenCalled();
  });

  it("ignores a drag too short to be a line, and keeps waiting", async () => {
    const seen = jest.fn();
    const view = await show(<Editable seen={seen} />);
    await dragFinger(place(start), beside(start, 40, 0), beside(start, 6, 0));
    expect(seen).not.toHaveBeenCalled();
    expect(drawn(view)).toEqual(["", ""]);
    await dragFinger(place(start), place(end));
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("gives the drag to the first that waits, over drawings already there", async () => {
    const [placed, first, second] = [jest.fn(), jest.fn(), jest.fn()];
    await show(
      chart(
        <>
          <TrendLine {...LINE} onChange={placed} />
          <FibonacciLevels onChange={first} />
          <TrendLine onChange={second} />
        </>,
      ),
    );
    await dragFinger(place(LINE.to), place(start));
    expect([placed, first, second].map(({ mock }) => mock.calls.length)).toEqual([0, 1, 0]);
  });

  it("makes way for a pinch", async () => {
    const seen = jest.fn();
    await show(<Editable seen={seen} />);
    expect(press(place(start)).fail).not.toHaveBeenCalled();
    expect(press(place(end), 2).fail).toHaveBeenCalled();
    expect(drawings().grab.get()).toBeNull();
  });
});

/** Texts on the canvas, as [text, color, x, baseline]. Record them before rendering. */
function recordTexts() {
  jest.spyOn(Skia, "Color").mockImplementation((color) => color as never);
  let color: unknown;
  jest.spyOn(Skia, "Paint").mockImplementation(
    () => ({ setColor: (next: unknown) => (color = next), setAntiAlias: () => {} }) as never,
  );
  (Skia.PictureRecorder as unknown as jest.Mock).mockImplementation(() => {
    let texts: unknown[][] = [];
    return {
      beginRecording: () => ({
        drawText: (text: string, x: number, y: number) => texts.push([text, color, x, y]),
      }),
      finishRecordingAsPicture: () => {
        const picture = { texts };
        texts = [];
        return picture;
      },
    };
  });
}
/** Undo the above: markers draw more than text. */
function ignorePictures() {
  const canvas = new Proxy({}, { get: () => () => {} });
  jest.spyOn(Skia, "Paint").mockImplementation(() => canvas as never);
  (Skia.PictureRecorder as unknown as jest.Mock).mockImplementation(() => ({
    beginRecording: () => canvas, finishRecordingAsPicture: () => ({}),
  }));
}
const textsOf = (view: View) =>
  view.container
    .queryAll(({ props }) => props.picture !== undefined)
    .flatMap(({ props }) => (props.picture as { get: () => { texts?: [string, string, number, number][] } }).get().texts ?? []);
type Box = { x: number; y: number; width: number; height: number };
/** Not the patch behind a label, which has a color of its own. */
const isBox = ({ props: { rect, color } }: { props: Record<string, unknown> }) =>
  (rect as SharedValue<Box> | undefined)?.get !== undefined && !String(color).startsWith("rgb(");
/** The fill and the outline of the only box. */
const boxOf = (view: View) => {
  const [fill, outline, ...rest] = view.container
    .queryAll(isBox);
  expect(rest).toEqual([]);
  expect(outline.props.rect).toBe(fill.props.rect);
  expect(outline.props.style).toBe("stroke");
  return (fill.props.rect as SharedValue<Box>).get();
};
const boxBetween = ({ from, to }: Drawing) => {
  const [a, b] = [place(from), place(to)];
  return closeBox({
    x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y),
  });
};
const closeBox = (box: Box) =>
  Object.fromEntries(Object.entries(box).map(([key, n]) => [key, expect.closeTo(n, 4)]));

describe("HorizontalLine", () => {
  const level = (price: number) =>
    segment({ ...place(at(0, price)), x: mockPadding.left }, { ...place(at(0, price)), x: 400 - mockPadding.right });
  const handle = (price: number) =>
    `O${plain({ x: (400 + mockPadding.left - mockPadding.right) / 2, y: place(at(0, price)).y })},5`;
  function Level({ initial, seen, props }: {
    initial?: number; seen?: jest.Mock; props?: Partial<LiveChartProps>;
  }) {
    const [price, setPrice] = useState(initial);
    const change = (next: number) => {
      seen?.(next);
      setPrice(next);
    };
    return chart(<HorizontalLine value={price} onChange={change} color={COLOR} />, props);
  }

  it("crosses the whole plot with its price on it, wherever the chart scrolls", async () => {
    recordTexts();
    const formatValue = (price: number) => `$${price.toFixed(1)}`;
    const view = await show(chart(<HorizontalLine value={150} color={COLOR} />, { formatValue, yAxis: false, badge: false }));
    expect(drawn(view)).toEqual([level(150)]);
    const label = () => textsOf(view).filter(([, color]) => color === COLOR);
    const { x, y } = place(at(-100, 150));
    expect(label()).toEqual([["$150.0", COLOR, x + 4, y - 4]]);
    // On a patch of background a little wider than the text.
    const patch = view.container.queryAll(({ props }) => props.rect !== undefined).map(({ props }) => props);
    expect(patch).toHaveLength(1);
    expect(patch[0].color).toMatch(/^rgb\(/);
    expect((patch[0].rect as SharedValue<Box>).get()).toMatchObject({ x: x + 1 });
    await act(async () => mockEngine.timestamp.set(NOW - 5000));
    expect(drawn(view)).toEqual([level(150)]);
    // At the top of the plot the label goes below the line.
    await act(async () => mockEngine.displayMax.set(150));
    expect(label()[0][3]).toBeGreaterThan(mockPadding.top + 4);
    await act(async () => mockEngine.displayMax.set(140));
    expect(drawn(view)).toEqual([""]);
    expect(label()).toEqual([]);
  });

  it("is placed under the finger by the next drag, however short, and follows it", async () => {
    const seen = jest.fn();
    const view = await show(<Level seen={seen} />);
    expect(drawn(view)).toEqual(["", ""]);
    const start = place(at(-50, 150));
    await act(async () => { hold(start, place(at(-40, 170))); });
    expect(drawn(view)).toEqual([level(170), handle(170)]);
    // Back to 5 px from where it started: too short for a drawing with two ends.
    const near = { x: start.x + 3, y: start.y - 4 };
    await act(async () => {
      handlers().onUpdate(near);
      lift();
    });
    const price = 150 + (4 / (300 - mockPadding.top - mockPadding.bottom)) * 100;
    expect(seen.mock.calls).toEqual([[expect.closeTo(price, 4)]]);
    expect(drawn(view)).toEqual([level(price), handle(price)]);
    // A tap places nothing.
    const tapped = jest.fn();
    await show(<Level key="tap" seen={tapped} />);
    await dragFinger(start, { x: start.x + 1, y: start.y });
    expect(tapped).not.toHaveBeenCalled();
  });

  it("moves up and down from anywhere along it, and stays on the plot", async () => {
    const seen = jest.fn();
    const view = await show(<Level initial={150} seen={seen} />);
    const down = beside(at(-90, 150), 0, 6);
    const moved = beside(at(-20, 170), 0, 6);
    await dragFinger(down, moved);
    expect(seen.mock.calls).toEqual([[expect.closeTo(170, 4)]]);
    expect(drawn(view)[0]).toBe(level(170));
    await dragFinger(place(at(-90, 170)), { x: 100, y: -200 });
    expect(seen).toHaveBeenLastCalledWith(expect.closeTo(200, 4));
  });

  it("takes zero for a level, on a percentage axis and else", async () => {
    const seen = jest.fn();
    const view = await render(<Level initial={0} seen={seen} />);
    await layOut();
    await act(async () => mockEngine.displayMin.set(-200));
    // Halfway between -200 and 200.
    const y = (300 - mockPadding.bottom + mockPadding.top) / 2;
    expect(drawn(view)[0]).toBe(segment({ x: mockPadding.left, y }, { x: 400 - mockPadding.right, y }));
    expect(press({ x: 60, y }).fail).not.toHaveBeenCalled();
  });

  it("gives back the value under the finger on a log axis and beside closed hours", async () => {
    const seen = jest.fn();
    const props = {
      priceScale: "logarithmic" as const, closedHours: [{ from: NOW - 5000, to: NOW - 45 }],
    };
    await show(<Level initial={120} seen={seen} props={props} />, true);
    await dragFinger(place(at(-50, 120), true), place(at(-30, 180), true));
    expect(seen.mock.calls).toEqual([[expect.closeTo(180, 4)]]);
  });

  it("lets touches through when it is fixed", async () => {
    await show(chart(<HorizontalLine value={150} />));
    expect(press(place(at(-50, 150))).fail).toHaveBeenCalled();
  });
});

describe("Rectangle", () => {
  function Rect({ initial, seen, props }: {
    initial?: Drawing; seen?: jest.Mock; props?: Partial<LiveChartProps>;
  }) {
    const [ends, setEnds] = useState(initial);
    const change = (next: Drawing) => {
      seen?.(next);
      setEnds(next);
    };
    return chart(<Rectangle from={ends?.from} to={ends?.to} onChange={change} color={COLOR} />, props);
  }
  const { from, to } = LINE;

  it("fills the area between two corners, up to just outside the plot", async () => {
    const view = await show(chart(<Rectangle {...LINE} color={COLOR} intervals={[4, 2]} />));
    expect(boxOf(view)).toEqual(boxBetween(LINE));
    expect(view.container.queryAll(({ props }) => String(props.intervals) === "4,2")).toHaveLength(1);
    // The left edge scrolls off: out of sight, but not far away.
    await act(async () => mockEngine.timestamp.set(NOW + 60));
    expect(boxOf(view).x).toBe(mockPadding.left - 20);
    await act(async () => mockEngine.timestamp.set(NOW + 1000));
    expect(boxOf(view)).toMatchObject({ x: mockPadding.left - 20, width: 0 });
  });

  it("is drawn by one drag, and shows its four handles", async () => {
    const seen = jest.fn();
    const view = await show(<Rect seen={seen} />);
    expect(boxOf(view)).toEqual({ x: -100, y: -100, width: 0, height: 0 });
    await act(async () => { hold(place(from), place(at(-40, 150)), place(to)); });
    expect(boxOf(view)).toEqual(boxBetween(LINE));
    expect(seen).not.toHaveBeenCalled();
    await act(async () => lift());
    expect(seen.mock.calls).toEqual([[close(LINE)]]);
    const corners = [from, to, { ...from, value: to.value }, { ...to, value: from.value }];
    expect(drawn(view)).toEqual([corners.map((corner) => `O${plain(place(corner))},5`).join(" ")]);
    // One too small is no box.
    seen.mockClear();
    await show(<Rect key="small" seen={seen} />);
    await dragFinger(place(from), beside(from, 5, -5));
    expect(seen).not.toHaveBeenCalled();
  });

  const target = at(-50, 140);
  it.each<[string, LiveChartPoint, Drawing]>([
    ["first corner", from, { from: target, to }],
    ["second corner", to, { from, to: target }],
    ["corner above the first", at(-60, 180), { from: { ...from, time: target.time }, to: { ...to, value: 140 } }],
    ["corner below the second", at(-20, 120), { from: { ...from, value: 140 }, to: { ...to, time: target.time } }],
  ])("resizes by its %s", async (_, corner, expected) => {
    const seen = jest.fn();
    const view = await show(<Rect initial={LINE} seen={seen} />);
    await dragFinger(place(corner), place(target));
    expect(seen.mock.calls).toEqual([[close(expected)]]);
    expect(boxOf(view)).toEqual(boxBetween(expected));
  });

  it("moves by any edge, and leaves touches inside to the chart", async () => {
    const seen = jest.fn();
    await show(<Rect initial={LINE} seen={seen} />);
    const inside = place(at(-40, 150));
    expect(press(inside).fail).toHaveBeenCalled();
    expect(drawings().hitTest(inside.x, inside.y)).toBe(false);
    // The left edge, then the top one.
    await dragFinger(place(at(-60, 150)), place(at(-65, 145)));
    const first = { from: at(-65, 115), to: at(-25, 175) };
    expect(seen).toHaveBeenLastCalledWith(close(first));
    await dragFinger(place(at(-45, 175)), place(at(-40, 180)));
    expect(seen).toHaveBeenLastCalledWith(close(LINE));
  });

  it("keeps real times and prices on a log axis with closed hours", async () => {
    const seen = jest.fn();
    const closedHours = [{ from: NOW - 5000, to: NOW - 45 }];
    // 55 s of trading before NOW, and 20 s.
    const initial = { from: { time: NOW - 5010, value: 120 }, to: at(-20, 180) };
    await show(<Rect initial={initial} seen={seen} props={{ closedHours, priceScale: "logarithmic" }} />, true);
    await act(async () => mockEngine.timestamp.set(NOW - 4955));
    await dragFinger(place(at(-55, 180), true), place(at(-65, 150), true));
    expect(seen.mock.calls).toEqual([
      [close({ from: { time: NOW - 5020, value: 120 }, to: at(-20, 150) })],
    ]);
  });
});

describe("Measure", () => {
  const [UP, DOWN] = ["#00ff00", "#ff0000"];
  const props: Partial<LiveChartProps> = {
    palette: { candleUp: UP, candleDown: DOWN }, formatValue: (price) => price.toFixed(1), yAxis: false, badge: false,
  };
  const labelOf = (view: View) => textsOf(view).filter(([text]) => text.includes(" · "));
  const colorsOf = (view: View) =>
    view.container
      .queryAll(isBox)
      .map(({ props: { color } }) => (color as SharedValue<string>).get());

  it("says how far the price moved, and turns red when it falls under the finger", async () => {
    recordTexts();
    const onChange = jest.fn();
    const view = await show(chart(<Measure {...LINE} onChange={onChange} />, props));
    expect(boxOf(view)).toEqual(boxBetween(LINE));
    expect(labelOf(view).map(([text, color]) => [text, color])).toEqual([["+60.0 (+50.00%) · 40s", UP]]);
    expect(colorsOf(view)).toEqual([UP, UP]);
    await act(async () => { hold(place(LINE.to), place(at(30, 108))); });
    // Held at the live edge, since the finger can't leave the plot.
    expect(labelOf(view).map(([text, color]) => [text, color])).toEqual([["-12.0 (-10.00%) · 1m", DOWN]]);
    expect(colorsOf(view)).toEqual([DOWN, DOWN]);
    await act(async () => lift());
    expect(onChange.mock.calls).toEqual([[close({ from: LINE.from, to: at(0, 108) })]]);
  });

  it("keeps its label on the plot, and drops it once the box is gone", async () => {
    recordTexts();
    const view = await show(chart(<Measure {...LINE} />, props));
    const { right } = mockPadding;
    await act(async () => mockEngine.timestamp.set(NOW - 55));
    const [[, , x, y]] = labelOf(view);
    expect(x).toBeLessThan(400 - right);
    expect(y).toBeGreaterThan(mockPadding.top);
    await act(async () => mockEngine.timestamp.set(NOW - 5000));
    expect(labelOf(view)).toEqual([]);
  });

  it.each([
    ["linear", "+60 (+50.00%) · 40s"],
    ["percentage", "+60.00 pts · 40s"],
    ["indexedTo100", "+60.00 pts · 40s"],
  ] as const)("on a %s LiveChartSeries says %s", async (priceScale, text) => {
    recordTexts();
    const series = makeMutable<SeriesConfig[]>([
      { id: "a", color: "red", data: [at(-90, 110), at(-10, 150)], value: 150 },
    ]);
    const measure = (ends: Drawing) => (
      <LiveChartSeries
        series={series} timeWindow={100} nowOverride={NOW} priceScale={priceScale}
        formatValue={priceScale === "linear" ? String : undefined}
      >
        <Measure {...ends} />
      </LiveChartSeries>
    );
    const view = await show(measure(LINE));
    expect(labelOf(view).map(([shown]) => shown)).toEqual([text]);
    await view.rerender(measure({ from: LINE.to, to: { ...LINE.from, time: NOW } }));
    const fall = priceScale === "linear" ? "-60 (-33.33%) · 20s" : "-60.00 pts · 20s";
    expect(labelOf(view).map(([shown]) => shown)).toEqual([fall]);
  });

  it("keeps to prices on a LiveChart whose axis shows percentages", async () => {
    recordTexts();
    const view = await show(chart(<Measure {...LINE} />, { ...props, priceScale: "percentage" }));
    expect(labelOf(view).map(([text]) => text)).toEqual(["+60.0 (+50.00%) · 40s"]);
  });
});

it.each([
  // Placing it, its line, its label, and the label's background and picture.
  ["HorizontalLine", <HorizontalLine key="a" value={150} />, 5],
  // Placing it and its box.
  ["Rectangle", <Rectangle key="a" {...LINE} />, 2],
  // The same, its color, its label, and the label's background and picture.
  ["Measure", <Measure key="a" {...LINE} />, 6],
])("%s recalculates only what it draws when the chart moves", async (_, tool, own) => {
  const run = () => mapperRunsDuring(() => mockEngine.timestamp.set(NOW + 1));
  const plain = await show(chart(<MovingAverage />));
  const before = [mapperCount(), run()];
  await plain.unmount();
  await show(chart(<><MovingAverage />{tool}</>));
  // One more for the clip, which only follows the chart's size.
  expect([mapperCount() - before[0], run() - before[1]]).toEqual([own + 1, own]);
});

describe.each<[string, (onChange: jest.Mock) => ReactElement, (view: View) => unknown]>([
  ["HorizontalLine", (onChange) => <HorizontalLine value={180} onChange={onChange} color={COLOR} />,
    (view) => drawn(view)],
  ["Rectangle", (onChange) => <Rectangle {...LINE} onChange={onChange} color={COLOR} />, boxOf],
  ["Measure", (onChange) => <Measure {...LINE} onChange={onChange} />, boxOf],
])("%s, as every drawing,", (_, tool, look) => {
  const grab = LINE.to;
  const target = at(-30, 160);

  it("returns to its props when the app keeps the old ones, and comes to rest", async () => {
    const onChange = jest.fn();
    const view = await show(chart(tool(onChange)));
    const before = look(view);
    // Whatever the drawing publishes makes the canvas draw again.
    let published = 0;
    view.container
      .queryAll(({ props }) => props.rect !== undefined || props.picture !== undefined || props.color === COLOR)
      .map(({ props }) => (props.rect ?? props.picture ?? props.path) as SharedValue<unknown>)
      .forEach((part, i) => part.addListener(-1 - i, () => published++));
    await dragFinger(place(grab), place(target));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(look(view)).not.toEqual(before);
    await act(async () => {
      jest.advanceTimersByTime(200);
      runMapperPass(2);
    });
    expect(look(view)).toEqual(before);
    expect(drawings().layer.drag.get()).toBeNull();
    expect(published).toBeGreaterThan(0);
    published = 0;
    await act(async () => {
      jest.advanceTimersByTime(1000);
      runMapperPass(5);
    });
    expect(published).toBe(0);
  });

  it("lets go when it is removed under the finger", async () => {
    const onChange = jest.fn();
    const view = await show(chart(tool(onChange)));
    await act(async () => { hold(place(grab), place(target)); });
    await view.rerender(chart(<MovingAverage />));
    expect(drawings().grab.get()).toBeNull();
    expect(drawings().layer.drag.get()).toBeNull();
    await act(async () => lift());
    expect(onChange).not.toHaveBeenCalled();
  });

  it("leaves touches elsewhere to the chart", async () => {
    const onChange = jest.fn();
    await show(chart(tool(onChange)));
    const elsewhere = place(at(-85, 110));
    expect(press(elsewhere).fail).toHaveBeenCalled();
    expect(drawings().hitTest(elsewhere.x, elsewhere.y)).toBe(false);
    expect(drawings().hitTest(place(grab).x, place(grab).y)).toBe(true);
  });

  it.each<[string, Partial<LiveChartProps>]>([
    ["sleeping", { paused: true, autoSleep: true }],
    ["static", { static: true }],
  ])("can be moved on a %s chart without waking it", async (__, props) => {
    const onChange = jest.fn();
    await show(chart(tool(onChange), props));
    const time = mockEngine.timestamp.get();
    await dragFinger(place(grab), place(target));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(mockEngine.timestamp.get()).toBe(time);
  });
});

describe("next to the chart's other gestures", () => {
  type Pan = GestureType & { config: { requireToFail?: GestureType[] } };
  const crosshair = () => mockHooks.crosshair as ReturnType<typeof useCrosshair>;
  const startScrub = (touch: Touch) => {
    const scrub = crosshair().gesture.handlers as unknown as PanHandlers;
    scrub.onTouchesDown({ changedTouches: [touch], allTouches: [touch], numberOfTouches: 1 }, manager());
    scrub.onStart(touch);
    const isScrubbing = crosshair().scrubGestureActive!.get();
    scrub.onUpdate({ x: touch.x + 5, y: touch.y });
    scrub.onFinalize({}, true);
    return isScrubbing;
  };

  it("goes ahead of scroll, reference lines and scrub", async () => {
    await show(
      chart(<TrendLine onChange={() => {}} />, {
        timeScroll: true, scrub: true, referenceLines: [{ id: "a", value: 150, draggable: true }],
      }),
    );
    (mockGesture as ComposedGesture).prepare();
    const { gesture } = drawings();
    const waitsForDrawing = (pan: unknown) => (pan as Pan).config.requireToFail?.includes(gesture!);
    expect(waitsForDrawing(mockHooks.scroll as ReturnType<typeof usePanScroll>)).toBe(true);
    expect(waitsForDrawing((mockHooks.lines as ReturnType<typeof useReferenceDrag>).gesture)).toBe(true);
    expect(waitsForDrawing(crosshair().gesture)).toBe(true);
  });

  it("lets one tap do one thing", async () => {
    ignorePictures();
    const onPress = jest.fn();
    const deselect = jest.fn();
    const { x, y } = place(LINE.to);
    const markers = makeMutable<Marker[]>([{ id: "m", ...LINE.to, kind: "trade" }]);
    const pressable = <TrendLine {...LINE} onPress={onPress} selected onDeselect={deselect} />;
    await show(chart(pressable, { timeScroll: true, scrubAction: true, markers }));
    (mockGesture as ComposedGesture).prepare();
    // The chart's own taps wait for this one, and never happen when it does.
    const own = mockHooks.tap as GestureType;
    const waits = (gesture: unknown) => (gesture as Pan).config.requireToFail?.includes(own);
    expect(waits(crosshair().tapGesture)).toBe(true);
    expect(waits(mockHooks.scroll as ReturnType<typeof usePanScroll>)).toBe(true);
    expect((own as Pan).config.requireToFail).toContain(drawings().gesture);
    // Markers can't be tapped here, so this one is only a picture on the line.
    await tap({ x, y });
    expect(onPress).toHaveBeenCalledTimes(1);

    // A marker that can be tapped is on top.
    await show(chart(pressable, { markers, onMarkerPress: () => {} }));
    expect(touchDown({ x, y })).toBe(false);
    expect(touchDown(place(at(-40, 150)))).toBe(true);
    // So is a reference line's badge, but not the rest of that line.
    const { left } = mockPadding;
    const line = { id: "r", value: 110, badge: true, label: "Order" };
    await show(chart(pressable, { referenceLines: [line], onReferenceLinePress: () => {} }));
    await act(async () => runMapperPass(2));
    const onLine = place(at(0, 110)).y;
    expect([left + 4, 200].map((at) => touchDown({ x: at, y: onLine }))).toEqual([false, true]);
    expect(deselect).not.toHaveBeenCalled();
  });

  it("holds the scrub back on a drawing and while one waits, and nowhere else", async () => {
    const view = await show(chart(<TrendLine {...LINE} onChange={() => {}} />));
    const elsewhere = place(at(-80, 190));
    await act(async () => {
      // Before the drawing's own pan has seen the touch.
      expect(startScrub(place(LINE.to))).toBe(false);
      expect(startScrub(elsewhere)).toBe(true);
      hold(place(LINE.to), elsewhere);
      expect(startScrub(elsewhere)).toBe(false);
      lift();
    });
    await view.rerender(chart(<TrendLine onChange={() => {}} />));
    await act(async () => expect(startScrub(elsewhere)).toBe(false));
    await view.rerender(chart(<TrendLine {...LINE} />));
    await act(async () => expect(startScrub(place(LINE.to))).toBe(true));
  });

  it("does not drag a placed order ticket along", async () => {
    await show(chart(<TrendLine {...LINE} onChange={() => {}} />, { scrubAction: true }));
    const { lockActive, lockX } = crosshair() as Required<ReturnType<typeof useCrosshair>>;
    const scrub = crosshair().gesture.handlers as unknown as PanHandlers;
    await act(async () => {
      lockX.set(50);
      lockActive.set(true);
      hold(place(LINE.to), place(at(-40, 150)));
      scrub.onStart(place(LINE.to));
      scrub.onUpdate(place(at(-40, 150)));
      expect(lockX.get()).toBe(50);
      lift();
      scrub.onUpdate({ x: 80, y: 100 });
      expect(lockX.get()).toBe(80);
    });
  });
});

describe("in LiveChartSeries", () => {
  const series = makeMutable<SeriesConfig[]>([
    { id: "a", color: "red", data: [at(-90, 110), at(-10, 150)], value: 150 },
    { id: "b", color: "blue", data: [at(-90, 180), at(-10, 120)], value: 120 },
  ]);
  function Series({ initial, seen, ...props }: {
    initial?: Drawing; seen?: (drawing: Drawing) => void;
  } & Partial<LiveChartSeriesProps>) {
    const [line, setLine] = useState(initial);
    const change = (next: Drawing) => {
      seen?.(next);
      setLine(next);
    };
    return (
      <LiveChartSeries series={series} timeWindow={100} nowOverride={NOW} {...props}>
        <TrendLine from={line?.from} to={line?.to} onChange={change} color={COLOR} />
      </LiveChartSeries>
    );
  }
  const crosshair = () => mockHooks.crosshair as ReturnType<typeof useCrosshairSeries>;

  it("draws a new line, then moves one end", async () => {
    const seen = jest.fn();
    const view = await show(<Series seen={seen} />);
    expect(drawn(view)[0]).toBe("");
    await dragFinger(place(LINE.from), place(at(-40, 150)), place(LINE.to));
    expect(drawn(view)).toEqual([segmentOf(LINE), circles(LINE)]);
    const moved = { from: LINE.from, to: at(-40, 130) };
    await dragFinger(place(LINE.to), place(moved.to));
    expect(drawn(view)).toEqual([segmentOf(moved), circles(moved)]);
    expect(seen.mock.calls).toEqual([[close(LINE)], [close(moved)]]);
  });

  it("goes ahead of scroll and scrub, on a drawing only", async () => {
    await show(<Series initial={LINE} timeScroll zoom scrub yAxis={{ scaleGesture: true }} />);
    const root = mockGesture as ComposedGesture;
    root.prepare();
    const all = root.toGestureArray();
    const own = all.indexOf(drawings().gesture!);
    // The price axis, the drawing, then its tap, panel edges, scroll, scrub and the pinch, which never waits.
    expect(own).toBe(2);
    const waits = all.slice(own + 1).map(({ config }) => config.requireToFail?.includes(all[own]) ?? false);
    expect(waits).toEqual([true, true, true, true, false]);
    const { deferHit } = mockHooks.axis as { deferHit: (x: number, y: number) => boolean };
    const [end, elsewhere] = [place(LINE.to), place(at(-80, 190))];
    expect(deferHit(end.x, end.y)).toBe(true);
    expect(deferHit(elsewhere.x, elsewhere.y)).toBe(false);
  });

  it.each([
    ["linear", 150],
    ["percentage", 40 / 1.1],
    [{ mode: "indexedTo100", base: "visible" }, 100 + 40 / 1.1],
  ] as const)("snaps to the points as drawn with a %s scale", async (priceScale, value) => {
    const seen = jest.fn();
    const line = { from: at(-60, value - 30), to: at(-20, value + 30) };
    // A static chart draws without a frame loop, which doesn't run here.
    await show(
      <LiveChartSeries series={series} timeWindow={100} nowOverride={NOW} priceScale={priceScale} static>
        <TrendLine {...line} onChange={seen} snap />
      </LiveChartSeries>,
    );
    // The range of `place`, moved to put the point at 150.
    const shift = value - 150;
    await act(async () => {
      mockEngine.timestamp.set(NOW);
      mockEngine.displayWindow.set(100);
      mockEngine.displayMin.set(100 + shift);
      mockEngine.displayMax.set(200 + shift);
      runMapperPass(2);
    });
    await dragFinger(place(at(-20, 180)), beside(at(-10, 150), 5, 6));
    const drawnPoint = (mockEngine as unknown as { series: SharedValue<SeriesConfig[]> }).series.get()[0].data[1];
    expect(drawnPoint).toEqual({ time: NOW - 10, value: expect.closeTo(value, 9) });
    expect(seen.mock.calls).toEqual([[{ from: line.from, to: drawnPoint }]]);
  });

  it("picks a drawing, unless a marker is on top", async () => {
    ignorePictures();
    const [onPress, onDeselect] = [jest.fn(), jest.fn()];
    const markers = makeMutable<Marker[]>([{ id: "m", ...LINE.to, kind: "trade" }]);
    const line = <TrendLine {...LINE} onPress={onPress} selected onDeselect={onDeselect} />;
    await show(
      <LiveChartSeries series={series} timeWindow={100} nowOverride={NOW} markers={markers} onMarkerPress={() => {}}>
        {line}
      </LiveChartSeries>,
    );
    await tap(place(LINE.to));
    expect(onPress).not.toHaveBeenCalled();
    await tap(place(at(-40, 150)));
    expect(onPress).toHaveBeenCalledTimes(1);
    await tap(place(at(-80, 190)));
    expect(onDeselect).toHaveBeenCalledTimes(1);
  });

  it("holds the scrub back while a finger has a drawing", async () => {
    await show(<Series initial={LINE} scrub={{ panGestureDelay: 0 }} />);
    const scrub = crosshair().gesture.handlers as unknown as PanHandlers;
    const start = place(at(-80, 190));
    await act(async () => {
      hold(place(LINE.to), place(at(-40, 150)));
      scrub.onStart(start);
      scrub.onUpdate(start);
      expect(crosshair().scrubActive.get()).toBe(false);
      lift();
      scrub.onStart(start);
      expect(crosshair().scrubActive.get()).toBe(true);
    });
  });
});
