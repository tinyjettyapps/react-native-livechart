import { normalizeClosedHours } from "../../src/math/closedHours";
import {
  boxLabelPlace,
  cornersBox,
  distanceToLine,
  draggedEnds,
  drawingLines,
  drawingView,
  formatLevel,
  formatSpan,
  grabDrawing,
  isTooShort,
  levelsBox,
  measureText,
  pressedDrawing,
  snapHeldEnd,
  toDrawingPoint,
  toScreen,
  visibleLine,
  type DrawingView,
  type SnapSource,
  type TouchableDrawing,
} from "../../src/math/drawings";
import type { CandlePoint, Drawing, LiveChartPoint } from "../../src/types";

const padding = { left: 10, right: 90, top: 20, bottom: 80 };
/** A 300 x 200 px plot at (10, 20): 100 s and prices 100 to 200, so 3 px a second and 2 px a price. */
const chart = {
  timestamp: 1100, displayWindow: 100, displayMin: 100, displayMax: 200, canvasWidth: 400, canvasHeight: 300,
};
const view = drawingView(chart, padding, false, null)!;
const at = (time: number, value: number) => ({ time, value });
const p = (x: number, y: number) => ({ x, y });
/** What an editable drawing hears of. */
const editable = { canDrag: true, canPress: false, canDeselect: false, snap: false };
const closeTo = (point: object) =>
  Object.fromEntries(Object.entries(point).map(([key, value]) => [key, expect.closeTo(value, 6)]));

describe("projection", () => {
  it("places times and values, in the future and off the axis too", () => {
    expect(toScreen(at(1000, 200), view)).toEqual(p(10, 20));
    expect(toScreen(at(1100, 100), view)).toEqual(p(310, 220));
    expect(toScreen(at(1200, 50), view)).toEqual(p(610, 320));
  });

  it("has no view before the chart is laid out or has a range", () => {
    expect(drawingView({ ...chart, canvasWidth: 0 }, padding, false, null)).toBeNull();
    expect(drawingView({ ...chart, displayMax: 100 }, padding, false, null)).toBeNull();
    expect(drawingView({ ...chart, displayWindow: 0 }, padding, false, null)).toBeNull();
  });

  it.each([
    ["linear", view],
    ["log", drawingView(chart, padding, true, null)!],
  ])("round-trips on a %s axis, off the plot too", (_, axis: DrawingView) => {
    for (const point of [at(1010, 110), at(1500, 900), at(500, 3)]) {
      expect(toDrawingPoint(toScreen(point, axis), axis)).toEqual(closeTo(point));
    }
  });

  it("spaces a log axis by ratio", () => {
    const log = drawingView(chart, padding, true, null)!;
    expect(toScreen(at(1000, Math.sqrt(100 * 200)), log).y).toBeCloseTo(120);
  });

  it("skips closed hours and gives real times back", () => {
    // Chart time stands still from 1050 to 9000, so the window ends at real time 9050.
    const closed = drawingView(chart, padding, false, normalizeClosedHours([{ from: 1050, to: 9000 }]))!;
    expect(toScreen(at(9010, 100), closed).x).toBe(10 + 60 * 3);
    expect(toDrawingPoint(p(190, 220), closed)).toEqual(at(9010, 100));
    expect(toDrawingPoint(p(40, 220), closed)).toEqual(at(1010, 100));
  });
});

describe("visibleLine", () => {
  const line = (a: ReturnType<typeof p>, b: ReturnType<typeof p>, extend: "none" | "right" | "both" = "none") => {
    const result = visibleLine(a, b, extend, view);
    return result && [result.x1, result.y1, result.x2, result.y2].map((n) => Math.round(n * 1e6) / 1e6);
  };

  it("cuts a line off at the plot's edges, or drops it", () => {
    expect(line(p(50, 50), p(60, 60))).toEqual([50, 50, 60, 60]);
    expect(line(p(-90, 120), p(410, 120))).toEqual([10, 120, 310, 120]);
    expect(line(p(100, -80), p(200, 120))).toEqual([150, 20, 200, 120]);
    expect(line(p(400, 50), p(500, 60))).toBeNull();
    expect(line(p(50, 0), p(300, 10))).toBeNull();
    // Both ends off, and the corner between them missed.
    expect(line(p(0, 35), p(20, 0))).toBeNull();
  });

  it("extends past the later end whichever way it was drawn", () => {
    expect(line(p(110, 100), p(210, 120), "right")).toEqual([110, 100, 310, 140]);
    expect(line(p(210, 120), p(110, 100), "right")).toEqual([310, 140, 110, 100]);
    expect(line(p(110, 100), p(210, 120), "both")).toEqual([10, 80, 310, 140]);
  });

  it("brings an extended line in from off screen", () => {
    expect(line(p(-190, 60), p(-90, 80), "right")).toEqual([10, 100, 310, 160]);
    expect(line(p(-190, 60), p(-90, 80))).toBeNull();
  });

  it("copes with vertical lines and with a point", () => {
    expect(line(p(100, 100), p(100, 120), "both")).toEqual([100, 20, 100, 220]);
    expect(line(p(100, 100), p(100, 100), "both")).toEqual([100, 100, 100, 100]);
  });
});

describe("Fibonacci levels", () => {
  const ends: Drawing = { from: at(1010, 110), to: at(1050, 190) };

  it("counts back from the end of the move", () => {
    const { levels } = drawingLines(ends, { kind: "fibonacci", extend: "none", levels: [0, 0.25, 1] }, view);
    expect(levels.map(({ level, y1 }) => [level, toDrawingPoint(p(0, y1), view).value])).toEqual([
      [0, 190], [0.25, 170], [1, 110],
    ]);
    expect(levels[0]).toMatchObject({ x1: 40, x2: 160, y1: 40, y2: 40 });
  });

  it("splits the move by price on a log axis too", () => {
    const log = drawingView(chart, padding, true, null)!;
    const { levels } = drawingLines(ends, { kind: "fibonacci", extend: "none", levels: [0.5] }, log);
    expect(toDrawingPoint(p(0, levels[0].y1), log).value).toBeCloseTo(150);
  });

  it("extends the levels but not the trend, and leaves out levels off the plot", () => {
    const { trend, levels } = drawingLines(ends, { kind: "fibonacci", extend: "right", levels: [0.5, 2] }, view);
    expect(levels.map(({ level, x1, x2 }) => [level, x1, x2])).toEqual([[0.5, 40, 310]]);
    expect(trend).toMatchObject({ x1: 40, x2: 160 });
  });

  it("fills between the outermost levels, up to the plot's edge", () => {
    expect(levelsBox(ends, { kind: "fibonacci", extend: "none", levels: [1, 0, 0.5] }, view)).toEqual({
      x: 40, y: 40, width: 120, height: 160,
    });
    // Level 2 is at a price of 30, below the plot.
    expect(levelsBox(ends, { kind: "fibonacci", extend: "right", levels: [0, 2] }, view)).toEqual({
      x: 40, y: 40, width: 270, height: 180,
    });
  });

  it("names levels without rounding noise", () => {
    expect([0, 0.236, 0.618, 1, 1.618].map(formatLevel)).toEqual(["0%", "23.6%", "61.8%", "100%", "161.8%"]);
  });
});

it("measures the distance to the line, not to its continuation", () => {
  const line = { x1: 0, y1: 0, x2: 10, y2: 0 };
  expect(distanceToLine(p(5, 3), line)).toBe(3);
  expect(distanceToLine(p(13, 4), line)).toBe(5);
  expect(distanceToLine(p(3, 4), { x1: 0, y1: 0, x2: 0, y2: 0 })).toBe(5);
});

describe("grabDrawing", () => {
  const trend = (id: string, from: ReturnType<typeof at>, to: ReturnType<typeof at>): TouchableDrawing => ({
    id, ends: { from, to }, shape: { kind: "trend", extend: "none" }, ...editable,
  });
  // On the canvas from (40, 200) to (160, 40).
  const line = trend("a", at(1010, 110), at(1050, 190));
  const grab = (drawings: TouchableDrawing[], x: number, y: number) => {
    const held = grabDrawing(drawings, p(x, y), view);
    return held && [held.id, held.part];
  };

  it("takes a handle within 22 px, the line within 14 px, and nothing else", () => {
    expect(grab([line], 40 + 21, 200)).toEqual(["a", "from"]);
    expect(grab([line], 160, 40 - 19)).toEqual(["a", "to"]);
    expect(grab([line], 105, 125)).toEqual(["a", "line"]);
    expect(grab([line], 130, 150)).toBeNull();
    expect(grab([], 105, 125)).toBeNull();
  });

  it("takes the closest of several handles", () => {
    const near = trend("b", at(1015, 110), at(1090, 110));
    expect(grab([line, near], 46, 200)).toEqual(["a", "from"]);
    expect(grab([line, near], 49, 200)).toEqual(["b", "from"]);
    expect(grab([near, line], 49, 200)).toEqual(["b", "from"]);
  });

  it("takes a drawing by any Fibonacci level", () => {
    const fibonacci: TouchableDrawing = {
      ...line, shape: { kind: "fibonacci", extend: "right", levels: [0.5] }, ...editable,
    };
    expect(grab([fibonacci], 300, 125)).toEqual(["a", "line"]);
    expect(grab([line], 300, 125)).toBeNull();
  });

  it("leaves the gutters alone, except for a handle at the edge", () => {
    const wide = trend("a", at(900, 150), at(1100, 150));
    expect(grab([wide], 315, 120)).toEqual(["a", "to"]);
    expect(grab([{ ...wide, ends: { from: at(900, 150), to: at(1200, 150) } }], 315, 120)).toBeNull();
    // The end at 900 s is off screen: its handle can't be seen.
    expect(grab([wide], 12, 120)).toEqual(["a", "line"]);
  });

  it("takes a horizontal line anywhere along it, by its value alone", () => {
    const horizontal: TouchableDrawing = {
      id: "a", ends: { from: at(0, 150), to: at(0, 150) }, shape: { kind: "horizontal" }, ...editable,
    };
    expect(grab([horizontal], 12, 120 + 13)).toEqual(["a", "to"]);
    expect(grab([horizontal], 308, 120 - 13)).toEqual(["a", "to"]);
    expect(grab([horizontal], 100, 120 + 16)).toBeNull();
    // Its handle in the middle reaches further.
    expect(grab([horizontal], 160, 120 + 20)).toEqual(["a", "to"]);
    // Above the visible prices there is nothing to hold.
    const off = { ...horizontal, ends: { from: at(0, 201), to: at(0, 201) } };
    expect(grab([off], 100, 20)).toBeNull();
    expect(drawingLines(off.ends, off.shape, view).trend).toBeNull();
  });

  it("takes a box by its corners and edges, never by its inside", () => {
    // On the canvas from (40, 40) to (220, 200).
    const box: TouchableDrawing = {
      id: "a", ends: { from: at(1010, 110), to: at(1070, 190) }, shape: { kind: "box" }, ...editable,
    };
    expect(grab([box], 42, 198)).toEqual(["a", "from"]);
    expect(grab([box], 218, 42)).toEqual(["a", "to"]);
    expect(grab([box], 42, 42)).toEqual(["a", "fromTo"]);
    expect(grab([box], 218, 198)).toEqual(["a", "toFrom"]);
    for (const [x, y] of [[130, 50], [130, 190], [50, 120], [210, 120]]) {
      expect(grab([box], x, y)).toEqual(["a", "line"]);
    }
    expect(grab([box], 130, 120)).toBeNull();
    expect(grab([box], 130, 56)).toBeNull();
    // The left edge is off screen: only the parts still on the plot can be held.
    const cut = { ...box, ends: { from: at(990, 110), to: at(1070, 190) } };
    expect(grab([cut], 12, 120)).toBeNull();
    expect(grab([cut], 12, 42)).toEqual(["a", "line"]);
  });

  it("gives the plot to the first drawing that waits", () => {
    const waiting = (id: string): TouchableDrawing => ({
      id, ends: null, shape: { kind: "trend", extend: "none" }, ...editable,
    });
    expect(grab([line, waiting("b"), waiting("c")], 40, 200)).toEqual(["b", "to"]);
    expect(grab([waiting("b")], 350, 120)).toBeNull();
    expect(grab([waiting("b")], 100, 250)).toBeNull();
  });
});

describe("pressedDrawing", () => {
  const drawing = (id: string, shape: TouchableDrawing["shape"], from: ReturnType<typeof at>, to: ReturnType<typeof at>) => ({
    id, ends: { from, to }, shape, canDrag: false, canPress: true, canDeselect: false, snap: false,
  });
  const press = (drawings: TouchableDrawing[], x: number, y: number) => pressedDrawing(drawings, p(x, y), view);
  // At y = 120 and, 30 px lower, at y = 150.
  const upper = drawing("upper", { kind: "horizontal" }, at(0, 150), at(0, 150));
  const lower = drawing("lower", { kind: "horizontal" }, at(0, 135), at(0, 135));

  it("reaches 22 px to either side of a line, locked or not", () => {
    expect([99, 97].map((y) => press([upper], 60, y))).toEqual(["upper", null]);
    expect(press([{ ...upper, canPress: false }], 60, 120)).toBeNull();
    expect(press([{ ...upper, ends: null }], 60, 120)).toBeNull();
  });

  it("picks the closest, whatever is on top", () => {
    for (const all of [[upper, lower], [lower, upper]]) {
      expect(press(all, 60, 132)).toBe("upper");
      expect(press(all, 60, 138)).toBe("lower");
    }
  });

  it("picks the one on top where two overlap", () => {
    // Crosses the upper line at (140, 120), at 45 degrees.
    const across = drawing("across", { kind: "trend", extend: "none" }, at(1030, 130), at(1070, 190));
    expect(press([upper, across], 135, 121)).toBe("across");
    expect(press([across, upper], 135, 121)).toBe("upper");
    // The other one is only near it here.
    expect(press([upper, across], 115, 121)).toBe("upper");
  });

  it("picks a box by its edges, never by its inside", () => {
    // On the canvas from (40, 40) to (220, 200).
    const box = drawing("box", { kind: "box" }, at(1010, 110), at(1070, 190));
    expect([[130, 55], [55, 120], [225, 205]].map(([x, y]) => press([box], x, y))).toEqual(["box", "box", "box"]);
    expect(press([box], 130, 120)).toBeNull();
    expect(press([upper, box], 130, 120)).toBe("upper");
  });

  it("ignores what is off the plot", () => {
    const off = drawing("off", { kind: "trend", extend: "none" }, at(900, 150), at(990, 150));
    expect(press([off], 12, 120)).toBeNull();
  });

  it("leaves a locked drawing's drags to what is under it", () => {
    expect(grabDrawing([upper], p(60, 120), view)).toBeNull();
    expect(grabDrawing([{ ...lower, canDrag: true }, upper], p(60, 137), view)).toMatchObject({ id: "lower", canPress: true });
    // One that is drawn first ignores taps until then.
    expect(grabDrawing([{ ...upper, ends: null, canDrag: true }], p(60, 120), view)).toMatchObject({ isNew: true, canPress: false });
  });
});

describe("draggedEnds", () => {
  const ends: Drawing = { from: at(1010, 110), to: at(1050, 190) };
  const line: TouchableDrawing = { id: "a", ends, shape: { kind: "trend", extend: "none" }, ...editable };
  const drag = (down: ReturnType<typeof p>, finger: ReturnType<typeof p>) =>
    draggedEnds({ ...grabDrawing([line], down, view)!, finger, dropped: null, snapped: null }, view);

  it("moves one end by as much as the finger, and keeps the other exactly", () => {
    // Picked up 5 px beside the handle: it must not jump under the finger.
    const moved = drag(p(45, 200), p(75, 180));
    expect(moved.from).toEqual(closeTo(at(1020, 120)));
    expect(moved.to).toBe(ends.to);
  });

  it("moves one time and one value with a box's other corners", () => {
    const box: TouchableDrawing = { ...line, shape: { kind: "box" }, ...editable };
    const drop = (down: ReturnType<typeof p>, finger: ReturnType<typeof p>) =>
      draggedEnds({ ...grabDrawing([box], down, view)!, finger, dropped: null, snapped: null }, view);
    // The top left corner is (40, 40): the time of `from`, the value of `to`.
    expect(drop(p(40, 40), p(70, 60))).toEqual({
      from: { time: expect.closeTo(1020, 6), value: 110 }, to: { time: 1050, value: expect.closeTo(180, 6) },
    });
    expect(drop(p(160, 200), p(190, 180))).toEqual({
      from: { time: 1010, value: expect.closeTo(120, 6) }, to: { time: expect.closeTo(1060, 6), value: 190 },
    });
  });

  it("keeps a horizontal line on the plot when it was picked up beside itself", () => {
    const horizontal: TouchableDrawing = {
      id: "a", ends: { from: at(0, 190), to: at(0, 190) }, shape: { kind: "horizontal" }, ...editable,
    };
    const held = grabDrawing([horizontal], p(100, 50), view)!;
    const move = (y: number) => draggedEnds({ ...held, finger: p(250, y), dropped: null, snapped: null }, view).to.value;
    // The line is 10 px above the finger.
    expect(move(110)).toBeCloseTo(160);
    expect(move(20)).toBeCloseTo(200);
    expect(move(900)).toBeCloseTo(100);
  });

  it("moves both ends with the line, off the plot if need be", () => {
    const moved = drag(p(100, 120), p(100 - 90, 120 - 40));
    expect(moved.from).toEqual(closeTo(at(980, 130)));
    expect(moved.to).toEqual(closeTo(at(1020, 210)));
  });

  it("keeps the shape on a log axis", () => {
    const log = drawingView(chart, padding, true, null)!;
    const down = toScreen(at(1030, Math.sqrt(110 * 190)), log);
    const held = grabDrawing([line], down, log)!;
    const moved = draggedEnds({ ...held, finger: p(down.x, down.y - 30), dropped: null, snapped: null }, log);
    // The same way up is the same ratio at both ends.
    expect(moved.from.value / 110).toBeCloseTo(Math.pow(2, 30 / 200));
    expect(moved.to.value / 190).toBeCloseTo(Math.pow(2, 30 / 200));
  });

  it("stops at the plot's edges", () => {
    expect(drag(p(40, 200), p(-500, 900)).from).toEqual(closeTo(at(1000, 100)));
    expect(drag(p(40, 200), p(900, -500)).from).toEqual(closeTo(at(1100, 200)));
  });

  it("stays where it was dropped", () => {
    const dropped = { from: at(1, 1), to: at(2, 2) };
    expect(draggedEnds({ ...grabDrawing([line], p(40, 200), view)!, dropped, snapped: null }, view)).toBe(dropped);
  });
});

it("drops new drawings that are too short, except a line across the plot", () => {
  const start = p(40, 200);
  const short = { from: at(1010, 110), to: at(1012, 112) };
  const long = { from: at(1010, 110), to: at(1013, 114) };
  const isDropped = (
    kind: "trend" | "horizontal" | "box", isNew: boolean, ends: Drawing, snap = false, moved = 5,
  ) => {
    const grab = grabDrawing([{ id: "a", ends: null, shape: { kind: "box" }, ...editable }], start, view)!;
    const drag = { ...grab, kind, isNew, finger: p(start.x + moved, start.y), snap, snapped: null, dropped: null, drop: 0 };
    return isTooShort(drag, start, ends, view);
  };
  expect(isDropped("trend", true, short)).toBe(true);
  expect(isDropped("box", true, short)).toBe(true);
  expect(isDropped("horizontal", true, short)).toBe(false);
  // Moving one end next to the other is up to the user.
  expect(isDropped("box", false, short)).toBe(false);
  expect(isDropped("box", true, long)).toBe(false);
  // An end jumped away, but the finger only slipped.
  expect(isDropped("box", true, long, true)).toBe(true);
  expect(isDropped("box", true, long, true, 11)).toBe(false);
});

describe("snapHeldEnd", () => {
  type Shape = TouchableDrawing["shape"];
  const snap = (
    finger: ReturnType<typeof p>, sources: SnapSource[], held: LiveChartPoint | null = null,
    on: DrawingView = view, shape: Shape = { kind: "trend", extend: "none" },
  ) => {
    const waiting = { id: "a", ends: null, shape, ...editable, snap: true };
    return snapHeldEnd(grabDrawing([waiting], finger, on)!, held, sources, on);
  };
  const candle = (time: number, [open, high, low, close]: number[]): CandlePoint => ({ time, open, high, low, close });
  // 30 px wide, from x = 100 to 130. Its prices are at y = 180, 120, 200 and 140.
  const A = candle(1030, [120, 150, 110, 140]);
  const live = candle(1050, [140, 170, 140, 160]);
  const candles: SnapSource[] = [{ data: [], candles: [candle(1000, [100, 100, 100, 100]), A], liveCandle: live, candleWidth: 10 }];
  const line = (...data: LiveChartPoint[]): SnapSource[] => [{ data }];

  it("jumps to a price of the candle under the end, at the candle's middle", () => {
    const at1035 = (value: number) => ({ time: 1035, value });
    expect([125, 135, 175, 205].map((y) => snap(p(101, y), candles))).toEqual([150, 140, 120, 110].map(at1035));
    // Within 12 px, up and down only.
    expect([109, 107].map((y) => snap(p(129, y), candles))).toEqual([at1035(150), null]);
    // Beside it there is none, whatever its prices.
    expect(snap(p(132, 120), candles)).toBeNull();
  });

  it("sees the live candle, also when its middle is past the plot", () => {
    expect(snap(p(165, 85), candles)).toEqual(at(1055, 170));
    const edge = [{ data: [], candles: [A], liveCandle: { ...live, time: 1097 }, candleWidth: 10 }];
    expect(snap(p(305, 85), edge)).toEqual(at(1100, 170));
  });

  it("jumps to the closest point of any visible line", () => {
    // At (100, 120) and (106, 80), then (109, 78) on a hidden line.
    const lines = [...line(at(1030, 150), at(1032, 170)), { data: [at(1033, 171)], visible: false }];
    // The first is closer in time.
    expect(snap(p(102, 86), lines)).toEqual(at(1032, 170));
    expect(snap(p(102, 110), lines)).toEqual(at(1030, 150));
    expect(snap(p(102, 100), lines)).toBeNull();
    expect(snap(p(109, 78), [lines[1]])).toBeNull();
    expect(snap(p(109, 78), [])).toBeNull();
  });

  it("keeps to what is on the plot", () => {
    expect(snap(p(12, 100), line(at(999, 160)))).toBeNull();
    expect(snap(p(100, 22), line(at(1030, 201)))).toBeNull();
    expect(snap(p(100, 22), [{ data: [], candles: [candle(1030, [201, 201, 201, 201])], candleWidth: 10 }])).toBeNull();
  });

  it("stays on a price until another is clearly closer", () => {
    // Halfway between 150 and 140 is y = 130.
    const follow = (from: number, ...ys: number[]) => {
      let held = snap(p(110, from), candles);
      return ys.map((y) => (held = snap(p(110, y), candles, held))?.value);
    };
    expect(follow(120, 131, 129, 131, 132, 134, 131, 129, 128, 126)).toEqual([150, 150, 150, 150, 140, 140, 140, 140, 150]);
    // The same between two points, sideways.
    const points = line(at(1030, 150), at(1034, 150));
    let held: LiveChartPoint | null = at(1030, 150);
    expect([106, 107, 105, 108, 110, 106].map((x) => (held = snap(p(x, 120), points, held))?.time)).toEqual(
      [1030, 1030, 1030, 1030, 1034, 1034],
    );
  });

  it("gives exact prices on a log axis, and real times beside closed hours", () => {
    const odd = 123.45678901234567;
    const log = drawingView(chart, padding, true, null)!;
    const { x, y } = toScreen(at(1030, odd), log);
    expect(snap(p(x + 2, y + 5), line(at(1030, odd)), null, log)!.value).toBe(odd);
    // Chart time 1060 is real time 9010.
    const closed = drawingView(chart, padding, false, normalizeClosedHours([{ from: 1050, to: 9000 }]))!;
    expect(snap(p(190, 120), line(at(1060, 150)), null, closed)).toEqual(at(9010, 150));
    // Held by its real time, too.
    expect(snap(p(190, 134), line(at(1060, 150)), at(9010, 150), closed)).toEqual(at(9010, 150));
    expect(snap(p(190, 134), line(at(1060, 150)), null, closed)).toBeNull();
  });

  it("is only for ends, and only when asked for", () => {
    const ends = { from: at(1010, 110), to: at(1050, 190) };
    const box = { id: "a", ends, shape: { kind: "box" as const }, ...editable, snap: true };
    const near = (down: ReturnType<typeof p>, drawing: TouchableDrawing) => {
      const grab = grabDrawing([drawing], down, view)!;
      // The top left corner is at (40, 40), and the finger 5 px to its right.
      return snapHeldEnd({ ...grab, finger: down }, null, line(at(1010, 189), at(1030, 189)), view);
    };
    expect(near(p(45, 40), box)).toEqual(at(1010, 189));
    expect(near(p(45, 40), { ...box, snap: false })).toBeNull();
    // On the top edge, the drawing moves as a whole.
    expect(near(p(100, 40), box)).toBeNull();
  });

  it("holds a horizontal line by the finger's time", () => {
    const ends = { from: at(0, 150), to: at(0, 150) };
    const level = { id: "a", ends, shape: { kind: "horizontal" as const }, ...editable, snap: true };
    const grab = grabDrawing([level], p(110, 122), view)!;
    expect(snapHeldEnd(grab, null, candles, view)!.value).toBe(150);
  });

  it("looks at few prices however many there are", () => {
    let reads = 0;
    const counted = <T,>(list: T[]) =>
      new Proxy(list, {
        get: (target, key) => {
          if (typeof key === "string" && /^\d+$/.test(key)) reads++;
          return Reflect.get(target, key);
        },
      });
    const many = Array.from({ length: 100_000 }, (_, i) => at(1000 + i / 1000, 150));
    // A thousand points share 3 px.
    expect(snap(p(160, 125), line(...[]).concat({ data: counted(many) }))).toEqual(at(1050, 150));
    expect(reads).toBeLessThan(1000);
    reads = 0;
    const bars = Array.from({ length: 100_000 }, (_, i) => candle(1050 - (99_999 - i) * 10, [150, 150, 150, 150]));
    expect(snap(p(170, 125), [{ data: [], candles: counted(bars), candleWidth: 10 }])).toEqual(at(1055, 150));
    expect(reads).toBeLessThan(50);
  });
});

describe("a box", () => {
  it("spans its corners whichever was first, and ends just outside the plot", () => {
    const box = { x: 40, y: 40, width: 120, height: 160 };
    expect(cornersBox({ from: at(1010, 110), to: at(1050, 190) }, view)).toEqual(box);
    expect(cornersBox({ from: at(1050, 190), to: at(1010, 110) }, view)).toEqual(box);
    expect(cornersBox({ from: at(0, 110), to: at(9000, 1e9) }, view)).toEqual({
      x: -10, y: 0, width: 340, height: 200,
    });
  });

  const label = (x: number, y: number, width: number, height: number) =>
    boxLabelPlace({ x, y, width, height }, 60, 12, 5, view);

  it("has its label centered above it, or inside when there is no room", () => {
    expect(label(40, 60, 120, 100)).toEqual(p(70, 55));
    expect(label(40, 30, 120, 100)).toEqual(p(70, 47));
    expect(label(40, 0, 120, 100)).toEqual(p(70, 37));
  });

  it("keeps the label on the plot, over the part that is", () => {
    expect(label(-10, 60, 60, 50)).toEqual(p(15, 55));
    expect(label(290, 60, 40, 50)).toEqual(p(245, 55));
    expect(label(-10, 60, 340, 50)).toEqual(p(130, 55));
    // All of it off one side.
    for (const [x, y] of [[-10, 60], [320, 60], [100, 0], [100, 230]]) {
      expect(label(x, y, 10, 10)).toBeNull();
    }
  });
});

describe("a measurement", () => {
  const price = (value: number) => value.toFixed(1);

  it.each([
    [0, "0s"], [0.4, "0s"], [-0.4, "0s"], [59.6, "1m"], [330, "5m 30s"], [3600, "1h"], [3605, "1h"],
    [3660, "1h 1m"], [2 * 86400 + 4 * 3600 + 59, "2d 4h"], [-90, "-1m 30s"],
  ])("writes %s seconds as %s", (seconds, text) => {
    expect(formatSpan(seconds)).toBe(text);
  });

  it("gives the change in price, percent and time", () => {
    const text = (from: number, to: number) =>
      measureText({ from: at(0, from), to: at(330, to) }, price, false);
    expect(text(200, 202.5)).toBe("+2.5 (+1.25%) · 5m 30s");
    expect(text(200, 197.5)).toBe("-2.5 (-1.25%) · 5m 30s");
    expect(text(200, 200)).toBe("0.0 (0.00%) · 5m 30s");
    // Nothing to take a percentage of. Below zero, up is still up.
    expect(text(0, 5)).toBe("+5.0 · 5m 30s");
    expect(text(-200, -100)).toBe("+100.0 (+50.00%) · 5m 30s");
  });

  it("gives points alone where the axis is not in prices", () => {
    const percent = (value: number) => `${value > 0 ? "+" : ""}${value}%`;
    const text = (from: number, to: number) =>
      measureText({ from: at(0, from), to: at(60, to) }, percent, true);
    expect(text(10, 11.25)).toBe("+1.25 pts · 1m");
    expect(text(1, -2)).toBe("-3.00 pts · 1m");
  });
});
