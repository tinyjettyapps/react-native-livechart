import { act, render, type RenderResult } from "@testing-library/react-native";
import { matchFont } from "@shopify/react-native-skia";
import type { ComponentProps } from "react";
import { makeMutable, type SharedValue } from "react-native-reanimated";

import { ReferenceLineOverlay } from "../../src/components/ReferenceLineOverlay";
import { DEFAULT_PADDING } from "../../src/draw/line";
import { computeReferenceLineLayout } from "../../src/hooks/useReferenceLine";
import { resolveTheme } from "../../src/theme";
import type { ReferenceLine } from "../../src/types";
import { installMapperRegistry, mapperRunsDuring } from "../support/mapperRuns";

installMapperRegistry();

const font = matchFont({ fontSize: 12 });
const palette = resolveTheme("#0080ff", "light");
const formatValue = (value: number) => value.toFixed(1);

async function show(line: ReferenceLine, props: Partial<ComponentProps<typeof ReferenceLineOverlay>> = {}) {
  const engine = {
    canvasWidth: makeMutable(400), canvasHeight: makeMutable(300),
    displayMin: makeMutable(0), displayMax: makeMutable(100),
    timestamp: makeMutable(1000), displayWindow: makeMutable(60), timeWindow: makeMutable(60),
  };
  const all = { engine, padding: DEFAULT_PADDING, line, palette, formatValue, font };
  const behind = await render(<ReferenceLineOverlay {...all} />);
  const above = await render(<ReferenceLineOverlay {...all} {...props} badgeLayer />);
  return { engine, behind, above };
}
/** Skia's nodes are plain views here, so they are told apart by their props. */
const withProp = (view: RenderResult, name: string) => view.container.queryAll(({ props }) => props[name] !== undefined);
function nodes(...views: RenderResult[]) {
  const count = (name: string) => views.reduce((sum, view) => sum + withProp(view, name).length, 0);
  // Only a chevron has round ends.
  return { pills: count("r"), words: count("text"), dashes: count("intervals"), chevrons: count("strokeCap") };
}
const words = (view: RenderResult) =>
  withProp(view, "text").map(({ props: { text } }) =>
    typeof text === "string" ? text : (text as SharedValue<string>).get());

const ALERT: ReferenceLine = { value: 50, label: "Alert", badge: { icon: "●" }, valueBadge: { position: "axis" } };

it.each<[string, ReferenceLine, ReturnType<typeof nodes>, boolean?]>([
  // Behind the chart nothing: the connector replaces the line. Of the chevrons only the name's.
  ["an alert", ALERT, { pills: 4, words: 3, dashes: 1, chevrons: 1 }],
  ["a name badge without an icon", { value: 50, badge: true }, { pills: 2, words: 1, dashes: 1, chevrons: 1 }],
  ["an icon alone", { value: 50, badge: { icon: "●", text: false } }, { pills: 2, words: 1, dashes: 1, chevrons: 1 }],
  ["a badge in the middle", { value: 50, badge: { position: "center" } }, { pills: 2, words: 1, dashes: 0, chevrons: 1 }],
  ["a price badge", { value: 50, valueBadge: true }, { pills: 2, words: 2, dashes: 1, chevrons: 1 }],
  ["a plain line", { value: 50, label: "Entry" }, { pills: 0, words: 1, dashes: 1, chevrons: 0 }],
  ["a band", { valueFrom: 20, valueTo: 40, label: "Band" }, { pills: 0, words: 1, dashes: 0, chevrons: 0 }],
  ["an alert with a tag of the app", ALERT, { pills: 0, words: 0, dashes: 1, chevrons: 0 }, true],
])("mounts only what %s can show", async (_, line, expected, ...[suppressTag]) => {
  const { behind, above } = await show(line, { suppressTag });
  expect(nodes(behind, above)).toEqual(expected);
});

it("has a node for everything any kind of line draws", async () => {
  const badges: Partial<ReferenceLine>[] = [
    {}, { offAxisBadge: true }, { badge: true }, { badge: { icon: "●" } }, { badge: { icon: "●", text: false } },
    { badge: { position: "center" } }, { badge: { position: "right" } },
  ];
  for (const badge of badges) {
    for (const valueBadge of [false, true, { position: "axis" }] as ReferenceLine["valueBadge"][]) {
      for (const fullWidth of [false, true]) {
        for (const value of [50, 150, -50]) {
          const line: ReferenceLine = { value, label: "Name", valueBadge, fullWidth, ...badge };
          const l = computeReferenceLineLayout(
            400, 300, DEFAULT_PADDING, line, formatValue, font, 0, 100, 0, 1,
          );
          const { behind, above } = await show(line);
          const drawn = nodes(above);
          const name = JSON.stringify(line);
          const missing = [
            l.visible && l.drawLine && nodes(behind).dashes === 0 && "line",
            l.connStart >= 0 && drawn.dashes === 0 && "connector",
            l.badge && drawn.pills < (l.valueBadge ? 4 : 2) && "name pill",
            l.valueBadge && drawn.pills < 2 && "price pill",
            drawn.chevrons < Number(l.chevronCx >= 0) + Number((l.valueBadge?.chevronCx ?? -1) >= 0) && "chevron",
            l.label !== "" && !words(above).includes(l.label) && "label",
            l.badge && words(above).includes("●") !== (l.icon !== "") && "icon",
            l.valueBadge && !words(above).includes(l.valueBadge.text) && "price",
          ].filter(Boolean);
          expect([name, missing]).toEqual([name, []]);
          await behind.unmount();
          await above.unmount();
        }
      }
    }
  }
});

it("moves a price badge only in a stack", async () => {
  const line: ReferenceLine = { value: 50, valueBadge: { position: "axis" } };
  // Read from the pill's group: an empty move would still cost three Skia calls.
  const move = (view: RenderResult) => withProp(view, "r")[0].parent!.props.transform;
  expect(move((await show(line)).above)).toBeUndefined();
  const tagStack = makeMutable({ offsets: [0], valueOffsets: [12] }) as never;
  expect(move((await show(line, { tagStack })).above).get()).toEqual([{ translateY: 12 }]);
});

it("follows the axis with a handful of calculations", async () => {
  const { engine, above } = await show(ALERT);
  const pillY = () => (withProp(above, "r")[0].props.y as SharedValue<number>).get();
  const before = pillY();
  let runs = 0;
  await act(async () => { runs = mapperRunsDuring(() => engine.displayMax.set(110)); });
  expect(pillY()).toBeGreaterThan(before);
  // Where the line is, whether its tags show, the connector, the chevron, and two for each pill.
  expect(runs).toBe(8);
});
