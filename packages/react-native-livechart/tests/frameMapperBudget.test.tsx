import { render } from "@testing-library/react-native";
import React from "react";
import { makeMutable } from "react-native-reanimated";
import { XAxisOverlay } from "../src/components/XAxisOverlay";
import { YAxisOverlay } from "../src/components/YAxisOverlay";
import { X_AXIS_LABEL_OFFSET_Y } from "../src/constants";
import type { EngineState } from "../src/core/useLiveChartEngine";
import { DEFAULT_PADDING } from "../src/draw/line";
import type { LabelSlot } from "../src/hooks/useLabelSlots";
import { resolveTheme } from "../src/theme";
import {
  installMapperRegistry,
  mapperCount,
  mapperRunsDuring,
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
