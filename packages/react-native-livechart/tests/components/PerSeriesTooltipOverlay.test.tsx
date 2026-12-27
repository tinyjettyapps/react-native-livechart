import type { SkFont } from "@shopify/react-native-skia";
import { act, render } from "@testing-library/react-native";
import React from "react";
import { makeMutable } from "react-native-reanimated";

import { PerSeriesTooltipOverlay } from "../../src/components/PerSeriesTooltipOverlay";
import { resolveScrub } from "../../src/core/resolveConfig";
import { HIDDEN_TOOLTIP, type TooltipLayout } from "../../src/hooks/crosshairShared";
import { resolveTheme } from "../../src/theme";
import { installMapperRegistry, mapperCount, mapperRunsDuring, runMapperPass } from "../support/mapperRuns";

installMapperRegistry();

const palette = resolveTheme("#3b82f6", "dark");
const config = resolveScrub({ seriesTooltip: true })!.seriesTooltip!;
const font = { getSize: () => 12 } as unknown as SkFont;

const pill = (i: number, x: number) => ({
  id: `s${i}`, color: `#00000${i}`, anchorX: x, anchorY: 10 * i, x: x + 8, y: 10 * i - 9, w: 80, h: 18,
  dotX: x + 14, dotY: 10 * i, label: `Coin ${i}`, labelX: x + 20, value: `${i}.50`, valueX: x + 60, baselineY: 10 * i + 4,
});
const layoutOf = (count: number, x: number, text = "12:00"): TooltipLayout => ({
  ...HIDDEN_TOOLTIP,
  perSeries: {
    pinned: false,
    timePill: { x, y: 4, w: 50, h: 16, text, textX: x + 5, baselineY: 15 },
    pills: Array.from({ length: count }, (_, i) => pill(i + 1, x)),
  },
});

type Props = Record<string, unknown>;
const read = (prop: unknown) => (prop && typeof prop === "object" && "get" in prop ? (prop as { get(): unknown }).get() : prop);

async function show(layout: TooltipLayout, seriesCount: number) {
  const shared = makeMutable(layout);
  const element = (count: number) => (
    <PerSeriesTooltipOverlay layout={shared} font={font} palette={palette} config={config} seriesCount={count} />
  );
  const before = mapperCount();
  const view = await render(element(seriesCount));
  await act(async () => runMapperPass(3));
  const all = (): Props[] =>
    view.root!.queryAll(() => true).concat(view.root!).map(({ props }) =>
      Object.fromEntries(Object.entries(props as Props).map(([name, prop]) => [name, read(prop)])));
  return {
    all,
    mappers: mapperCount() - before,
    texts: () => all().filter(({ text }) => text !== undefined).map(({ text, x, y }) => [text, x, y]),
    set: (next: TooltipLayout) => act(async () => { shared.set(next); runMapperPass(3); }),
    recount: (count: number) => act(async () => { await view.rerender(element(count)); runMapperPass(3); }),
  };
}

describe("PerSeriesTooltipOverlay", () => {
  it("puts every part where the layout says", async () => {
    const { all, texts, set } = await show(layoutOf(2, 100), 2);
    for (const x of [100, 130]) {
      await set(layoutOf(2, x));
      expect(texts()).toEqual([
        ["12:00", x + 5, 15],
        ["Coin 1", x + 20, 14], ["1.50", x + 60, 14],
        ["Coin 2", x + 20, 24], ["2.50", x + 60, 24],
      ]);
      const nodes = all();
      expect(nodes.filter(({ width }) => width === 80).map((box) => [box.x, box.y, box.height])).toEqual(
        // Filled and outlined, each.
        [[x + 8, 1, 18], [x + 8, 1, 18], [x + 8, 11, 18], [x + 8, 11, 18]],
      );
      expect(nodes.filter(({ width }) => width === 50)).toHaveLength(2);
      expect(nodes.filter(({ cx }) => cx !== undefined).map(({ cx, cy, color }) => [cx, cy, color])).toEqual([
        [x, 10, "#000001"], [x + 14, 10, "#000001"], [x, 20, "#000002"], [x + 14, 20, "#000002"],
      ]);
      expect(nodes.flatMap(({ clip }) => (clip ? [clip] : []))).toEqual([
        { x, y: 4, width: 50, height: 16 }, { x: x + 8, y: 1, width: 80, height: 18 }, { x: x + 8, y: 11, width: 80, height: 18 },
      ]);
    }
  });

  it("hides the labels without a value, and all of them without a crosshair", async () => {
    const { all, texts, set, recount } = await show(layoutOf(3, 100), 3);
    const opacities = () => all().flatMap(({ opacity }) => (opacity === undefined ? [] : [opacity]));
    expect(opacities()).toEqual([1, 1, 1, 1]);
    await set(layoutOf(1, 100));
    expect(opacities()).toEqual([1, 1, 0, 0]);
    await set(HIDDEN_TOOLTIP);
    expect(opacities()).toEqual([0, 0, 0, 0]);
    await set(layoutOf(4, 100));
    await recount(4);
    expect(opacities()).toEqual([1, 1, 1, 1, 1]);
    expect(texts()).toHaveLength(9);
  });

  it("runs the same two calculations for any number of series", async () => {
    expect((await show(layoutOf(1, 100), 1)).mappers).toBe(2);
    const { mappers, set } = await show(layoutOf(8, 100), 8);
    expect(mappers).toBe(2);
    expect(await mapperRunsDuring(() => set(layoutOf(8, 120)))).toBe(2);
  });
});
