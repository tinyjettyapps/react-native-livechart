import { normalizeClosedHours } from "../../src/math/closedHours";
import {
  distanceToLine,
  draggedEnds,
  drawingLines,
  drawingView,
  formatLevel,
  grabDrawing,
  levelsBox,
  toDrawingPoint,
  toScreen,
  visibleLine,
  type DrawingView,
  type EditableDrawing,
} from "../../src/math/drawings";
import type { Drawing } from "../../src/types";

const padding = { left: 10, right: 90, top: 20, bottom: 80 };
/** A 300 x 200 px plot at (10, 20): 100 s and prices 100 to 200, so 3 px a second and 2 px a price. */
const chart = {
  timestamp: 1100, displayWindow: 100, displayMin: 100, displayMax: 200, canvasWidth: 400, canvasHeight: 300,
};
const view = drawingView(chart, padding, false, null)!;
const at = (time: number, value: number) => ({ time, value });
const p = (x: number, y: number) => ({ x, y });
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
    const { levels } = drawingLines(ends, { extend: "none", levels: [0, 0.25, 1] }, view);
    expect(levels.map(({ level, y1 }) => [level, toDrawingPoint(p(0, y1), view).value])).toEqual([
      [0, 190], [0.25, 170], [1, 110],
    ]);
    expect(levels[0]).toMatchObject({ x1: 40, x2: 160, y1: 40, y2: 40 });
  });

  it("splits the move by price on a log axis too", () => {
    const log = drawingView(chart, padding, true, null)!;
    const { levels } = drawingLines(ends, { extend: "none", levels: [0.5] }, log);
    expect(toDrawingPoint(p(0, levels[0].y1), log).value).toBeCloseTo(150);
  });

  it("extends the levels but not the trend, and leaves out levels off the plot", () => {
    const { trend, levels } = drawingLines(ends, { extend: "right", levels: [0.5, 2] }, view);
    expect(levels.map(({ level, x1, x2 }) => [level, x1, x2])).toEqual([[0.5, 40, 310]]);
    expect(trend).toMatchObject({ x1: 40, x2: 160 });
  });

  it("fills between the outermost levels, up to the plot's edge", () => {
    expect(levelsBox(ends, { extend: "none", levels: [1, 0, 0.5] }, view)).toEqual({
      x: 40, y: 40, width: 120, height: 160,
    });
    // Level 2 is at a price of 30, below the plot.
    expect(levelsBox(ends, { extend: "right", levels: [0, 2] }, view)).toEqual({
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
  const trend = (id: string, from: ReturnType<typeof at>, to: ReturnType<typeof at>): EditableDrawing => ({
    id, ends: { from, to }, extend: "none", levels: null,
  });
  // On the canvas from (40, 200) to (160, 40).
  const line = trend("a", at(1010, 110), at(1050, 190));
  const grab = (drawings: EditableDrawing[], x: number, y: number) => {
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
    const fibonacci = { ...line, extend: "right" as const, levels: [0.5] };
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

  it("gives the plot to the first drawing that waits", () => {
    const waiting = (id: string): EditableDrawing => ({ id, ends: null, extend: "none", levels: null });
    expect(grab([line, waiting("b"), waiting("c")], 40, 200)).toEqual(["b", "to"]);
    expect(grab([waiting("b")], 350, 120)).toBeNull();
    expect(grab([waiting("b")], 100, 250)).toBeNull();
  });
});

describe("draggedEnds", () => {
  const ends: Drawing = { from: at(1010, 110), to: at(1050, 190) };
  const line: EditableDrawing = { id: "a", ends, extend: "none", levels: null };
  const drag = (down: ReturnType<typeof p>, finger: ReturnType<typeof p>) =>
    draggedEnds({ ...grabDrawing([line], down, view)!, finger, dropped: null }, view);

  it("moves one end by as much as the finger, and keeps the other exactly", () => {
    // Picked up 5 px beside the handle: it must not jump under the finger.
    const moved = drag(p(45, 200), p(75, 180));
    expect(moved.from).toEqual(closeTo(at(1020, 120)));
    expect(moved.to).toBe(ends.to);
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
    const moved = draggedEnds({ ...held, finger: p(down.x, down.y - 30), dropped: null }, log);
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
    expect(draggedEnds({ ...grabDrawing([line], p(40, 200), view)!, dropped }, view)).toBe(dropped);
  });
});
