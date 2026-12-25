import { render, renderHook } from "@testing-library/react-native";
import React from "react";
import { makeMutable, type SharedValue } from "react-native-reanimated";
import { Skia } from "@shopify/react-native-skia";
import { BadgeOverlay } from "../src/components/BadgeOverlay";
import { CrosshairOverlay } from "../src/components/CrosshairOverlay";
import { LoadingOverlay } from "../src/components/LoadingOverlay";
import { XAxisOverlay } from "../src/components/XAxisOverlay";
import { YAxisOverlay } from "../src/components/YAxisOverlay";
import { X_AXIS_LABEL_OFFSET_Y } from "../src/constants";
import type { EngineState } from "../src/core/useLiveChartEngine";
import { DEFAULT_PADDING } from "../src/draw/line";
import type { TooltipLayout } from "../src/hooks/crosshairShared";
import type { LabelSlot } from "../src/hooks/useLabelSlots";
import { useFields } from "../src/hooks/useFields";
import { useLiveDot } from "../src/hooks/useLiveDot";
import { useXAxis } from "../src/hooks/useXAxis";
import { useYAxis } from "../src/hooks/useYAxis";
import { resolveTheme } from "../src/theme";
import {
  installMapperRegistry,
  mapperCount,
  mapperRunsDuring,
  runMapperPass,
} from "./support/mapperRuns";

// How many Reanimated mappers a frame runs, with the real mapper registry. Each
// run is interpreted JS on the phone's UI thread, multiplied by every live chart.
const mockSlots: LabelSlot[] = [];
jest.mock("../src/components/AnimatedLabel", () => ({
  AnimatedLabel: ({ slot }: { slot: LabelSlot }) => {
    mockSlots.push(slot);
    return null;
  },
}));
installMapperRegistry();

const palette = resolveTheme("#3b82f6", "dark");
const font = {
  getSize: () => 12,
  measureText: (s: string) => ({ x: 0, y: 0, width: s.length * 7, height: 12 }),
  getMetrics: () => ({ ascent: -9.6, descent: 2.4, leading: 0 }),
} as never;

function makeEngine(): EngineState {
  return {
    canvasWidth: makeMutable(400),
    canvasHeight: makeMutable(300),
    timestamp: makeMutable(1000),
    displayMin: makeMutable(0),
    displayMax: makeMutable(1),
    displayWindow: makeMutable(60),
    timeWindow: makeMutable(60),
    displayValue: makeMutable(0.5),
    data: makeMutable([{ time: 999, value: 0.5 }]),
    viewEnd: makeMutable<number | null>(null),
  } as unknown as EngineState;
}

beforeEach(() => {
  mockSlots.length = 0;
});

describe("axis labels", () => {
  it("moves every X label with one mapper besides its two geometry inputs", async () => {
    const entries = makeMutable([
      { x: 100, label: "10:00", alpha: 1 },
      { x: 200, label: "10:01", alpha: 1 },
    ]);
    await render(
      <XAxisOverlay
        entries={entries}
        engine={makeEngine()}
        padding={DEFAULT_PADDING}
        palette={palette}
        font={font}
      />,
    );
    expect(mapperCount()).toBe(3);
    const runs = mapperRunsDuring(() =>
      entries.set([{ x: 90, label: "10:00", alpha: 0.5 }]),
    );
    expect(runs).toBe(3);
    const read = (slot: LabelSlot) => [
      slot.x.get(),
      slot.y.get(),
      slot.text.get(),
      slot.opacity.get(),
    ];
    const labelY = 300 - DEFAULT_PADDING.bottom + X_AXIS_LABEL_OFFSET_Y;
    expect(read(mockSlots[0])).toEqual([90 - 17.5, labelY, "10:00", 0.5]);
    // The label that went away hides; the empty rest of the pool stays as it was.
    expect(read(mockSlots[1])).toEqual([-200, -200, " ", 0]);
    expect(read(mockSlots[9])).toEqual([-200, -200, " ", 0]);
  });

  it("moves every Y label with one mapper, and notifies only what changed", async () => {
    const entries = makeMutable([{ y: 50, label: "1.00", alpha: 1 }]);
    await render(
      <YAxisOverlay
        entries={entries}
        engine={makeEngine()}
        padding={DEFAULT_PADDING}
        palette={palette}
        font={font}
      />,
    );
    // Column, grid path, labels, pool growth, slots.
    expect(mapperCount()).toBe(5);
    const changed = jest.fn();
    mockSlots.forEach((slot) =>
      Object.values(slot).forEach((field) => field.addListener(-1, changed)),
    );
    expect(
      mapperRunsDuring(() => entries.set([{ y: 40, label: "1.00", alpha: 1 }])),
    ).toBe(5);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(mockSlots[0].y.get()).toBe(40 + 3.6);
  });
});

describe("overlays that a frame doesn't move", () => {
  // Everything the engine publishes in a frame except the canvas size.
  const publish = (engine: EngineState) => () => {
    engine.timestamp.set(engine.timestamp.get() + 1);
    engine.displayValue.set(engine.displayValue.get() + 0.01);
    engine.displayMax.set(engine.displayMax.get() + 0.01);
  };

  it("leaves the hidden loading shell alone", async () => {
    const engine = makeEngine();
    await render(
      <LoadingOverlay
        engine={engine}
        padding={DEFAULT_PADDING}
        palette={palette}
        font={font}
        morphT={makeMutable(1)}
        isLoading={makeMutable<boolean>(false)}
        isEmpty={makeMutable<boolean>(false)}
        emptyText="No data"
        strokeWidth={2}
        isStatic
      />,
    );
    expect(mapperCount()).toBeGreaterThan(0);
    expect(mapperRunsDuring(publish(engine))).toBe(0);
    // Its layout still follows the canvas.
    expect(mapperRunsDuring(() => engine.canvasWidth.set(500))).toBeGreaterThan(0);
  });

  it("leaves the hidden crosshair's lines alone", async () => {
    const engine = makeEngine();
    await render(
      <CrosshairOverlay
        scrubX={makeMutable(-1)}
        crosshairOpacity={makeMutable(0)}
        tooltipLayout={makeMutable({} as TooltipLayout)}
        scrubActive={makeMutable<boolean>(false)}
        engine={engine}
        padding={DEFAULT_PADDING}
        palette={palette}
        font={font}
        showTooltip={false}
      />,
    );
    expect(mapperCount()).toBeGreaterThan(0);
    expect(mapperRunsDuring(publish(engine))).toBe(0);
  });
});

describe("axis entries", () => {
  it("rebuilds the price axis for the range, not the clock or the live value", async () => {
    const engine = makeEngine();
    await renderHook(() =>
      useYAxis(engine, DEFAULT_PADDING, (v) => v.toFixed(2), font),
    );
    runMapperPass(100);
    expect(mapperRunsDuring(() => engine.timestamp.set(1001))).toBe(0);
    expect(mapperRunsDuring(() => engine.displayValue.set(0.6))).toBe(0);
    expect(mapperRunsDuring(() => engine.displayMax.set(1.1))).toBe(1);
  });

  it("rebuilds the time axis for the clock, not the range or the live value", async () => {
    const engine = makeEngine();
    await renderHook(() =>
      useXAxis(engine, DEFAULT_PADDING, (t) => String(t), font),
    );
    runMapperPass(100);
    expect(mapperRunsDuring(() => engine.displayMax.set(1.1))).toBe(0);
    expect(mapperRunsDuring(() => engine.displayValue.set(0.6))).toBe(0);
    expect(mapperRunsDuring(() => engine.timestamp.set(1001))).toBe(1);
  });

  it("finishes a price label's fade after the engine stops publishing", async () => {
    const engine = makeEngine();
    const { result } = await renderHook(() =>
      useYAxis(engine, DEFAULT_PADDING, (v) => v.toFixed(2), font),
    );
    const alphas = () =>
      result.current.yAxisEntries.get().map((entry) => entry.alpha);
    runMapperPass(100);
    const settledBefore = alphas();
    engine.displayMax.set(3);
    const started = alphas();
    runMapperPass(100);
    const settled = alphas();
    expect(settled).not.toEqual(started);
    expect(settledBefore).not.toEqual(settled);
    // Settled: another pass changes nothing.
    expect(mapperRunsDuring(() => runMapperPass(1))).toBe(0);
    expect(alphas()).toEqual(settled);
  });
});

describe("live dot", () => {
  const mountDot = async (engine: EngineState, trackWhileParked = false) =>
    (
      await renderHook(() =>
        useLiveDot(engine as never, DEFAULT_PADDING, undefined, false, trackWhileParked),
      )
    ).result.current;

  it("doesn't track the clock while it sits at the right edge", async () => {
    const engine = makeEngine();
    const dot = await mountDot(engine);
    expect(mapperRunsDuring(() => engine.timestamp.set(1001))).toBe(0);
    const y = dot.dotY.get();
    engine.displayValue.set(0.9);
    expect(dot.dotY.get()).toBeLessThan(y);
    engine.canvasWidth.set(500);
    expect(dot.dotX.get()).toBe(500 - DEFAULT_PADDING.right);
  });

  it("still tracks the clock when it follows a parked chart", async () => {
    const engine = makeEngine();
    const dot = await mountDot(engine, true);
    (engine as unknown as { viewEnd: SharedValue<number | null> }).viewEnd.set(1000);
    const x = dot.dotX.get();
    engine.timestamp.set(1010);
    expect(dot.dotX.get()).toBeLessThan(x);
  });
});

describe("useFields", () => {
  it("splits an object with one mapper and notifies only changed fields", async () => {
    const source = makeMutable({ x: 1, label: "a", unused: 0 });
    const { result } = await renderHook(() => useFields(source, ["x", "label"]));
    expect(mapperCount()).toBe(1);
    const onX = jest.fn();
    const onLabel = jest.fn();
    result.current.x.addListener(-1, onX);
    result.current.label.addListener(-1, onLabel);
    expect(
      mapperRunsDuring(() => source.set({ x: 2, label: "a", unused: 1 })),
    ).toBe(1);
    expect([result.current.x.get(), result.current.label.get()]).toEqual([2, "a"]);
    expect(onX).toHaveBeenCalledTimes(1);
    expect(onLabel).not.toHaveBeenCalled();
  });

  it("draws the badge with one mapper", async () => {
    const badge = makeMutable({
      path: Skia.Path.Make(), textX: 1, textY: 2, text: "9.99", bgColor: "#000", textColor: "#fff",
    });
    await render(<BadgeOverlay badge={badge} font={font} />);
    expect(mapperCount()).toBe(1);
  });
});

it("measures an axis label once, however often the axis moves", async () => {
  const measureText = jest.fn((s: string) => ({ x: 0, y: 0, width: s.length * 7, height: 12 }));
  const countingFont = {
    getSize: () => 12,
    measureText,
    getMetrics: () => ({ ascent: -9.6, descent: 2.4, leading: 0 }),
  } as never;
  const entries = makeMutable([{ y: 50, label: "1.00", alpha: 1 }]);
  await render(
    <YAxisOverlay
      entries={entries} engine={makeEngine()} padding={DEFAULT_PADDING}
      palette={palette} font={countingFont}
    />,
  );
  measureText.mockClear();
  for (let y = 0; y < 20; y++) entries.set([{ y, label: "1.00", alpha: 1 }]);
  expect(measureText).not.toHaveBeenCalled();
  entries.set([{ y: 50, label: "100.00", alpha: 1 }]);
  expect(measureText).toHaveBeenCalledTimes(1);
});
