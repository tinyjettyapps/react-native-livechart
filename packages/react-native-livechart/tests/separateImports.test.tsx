import { render } from "@testing-library/react-native";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import React from "react";
import * as root from "react-native-livechart";
import * as chart from "react-native-livechart/chart";
import * as drawings from "react-native-livechart/drawings";
import * as indicators from "react-native-livechart/indicators";
import * as series from "react-native-livechart/series";
import * as utils from "react-native-livechart/utils";
import { makeMutable } from "react-native-reanimated";
import ts from "typescript";

import type { SeriesConfig } from "../src/types";

const PACKAGE = resolve(__dirname, "..");
const SOURCE = join(PACKAGE, "src");
const LIVE_CHART = "components/LiveChart.tsx";
const LIVE_CHART_SERIES = "components/LiveChartSeries.tsx";
const subpaths: Record<string, Record<string, unknown>> = { chart, series, indicators, drawings, utils };

const importsOf = new Map<string, string[]>();
/** The files a source file loads when it runs: type imports are gone, as in a bundle. */
function filesImportedBy(file: string): string[] {
  let files = importsOf.get(file);
  if (!files) {
    const { outputText } = ts.transpileModule(readFileSync(join(SOURCE, file), "utf8"), {
      fileName: file,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.ReactJSX },
    });
    files = ts.preProcessFile(outputText).importedFiles
      .filter(({ fileName }) => fileName.startsWith("."))
      .map(({ fileName }) => {
        const target = join(dirname(file), fileName);
        const found = [".ts", ".tsx", "/index.ts"].find((end) => existsSync(join(SOURCE, target + end)));
        if (!found) throw new Error(`${file} imports ${fileName}, which is not a source file`);
        return target + found;
      });
    importsOf.set(file, files);
  }
  return files;
}
function filesReachedFrom(entry: string): string[] {
  const reached = new Set([entry]);
  for (const file of reached) filesImportedBy(file).forEach((next) => reached.add(next));
  return [...reached];
}

describe("separate imports", () => {
  it("cover every export of the root, each in exactly one place", () => {
    const wrong = Object.keys(root).flatMap((name) => {
      const places = Object.keys(subpaths).filter((path) => name in subpaths[path]);
      if (places.length === 1) return [];
      return places.length === 0
        ? `${name}: export it from one of src/{${Object.keys(subpaths).join(",")}}.ts too`
        : `${name}: exported by ${places.join(" and ")}, keep one`;
    });
    expect(wrong).toEqual([]);
  });

  it("export nothing that the root lacks, and the very same things", () => {
    for (const exported of Object.values(subpaths)) {
      for (const [name, value] of Object.entries(exported)) {
        expect([name, (root as Record<string, unknown>)[name] === value]).toEqual([name, true]);
      }
    }
  });

  it.each([
    ["chart", [LIVE_CHART_SERIES, "core/useLiveChartSeriesEngine.ts"]],
    ["series", [LIVE_CHART, "core/useLiveChartEngine.ts"]],
    ["indicators", [LIVE_CHART, LIVE_CHART_SERIES]],
    ["drawings", [LIVE_CHART, LIVE_CHART_SERIES]],
    ["utils", [LIVE_CHART, LIVE_CHART_SERIES]],
  ])("%s stays clear of what it is meant to leave out", (path, leftOut) => {
    const reached = filesReachedFrom(`${path}.ts`);
    expect(reached.length).toBeGreaterThan(1);
    expect(leftOut.filter((file) => reached.includes(file))).toEqual([]);
    expect(reached).not.toContain("index.ts");
  });

  it("utils stays small", () => {
    const reached = filesReachedFrom("utils.ts");
    expect(reached.filter((file) => /^(components|core)\//.test(file))).toEqual([
      "components/LiveChartTransition.tsx",
    ]);
    expect(reached.length).toBeLessThanOrEqual(20);
  });

  // Metro uses `exports` or, when that is turned off, the folder's package.json. Were they
  // to name different files, one app would hold the chart's contexts twice.
  it("lead to the same file with and without package exports", () => {
    const read = (file: string) => JSON.parse(readFileSync(join(PACKAGE, file), "utf8"));
    const manifest = read("package.json");
    expect(Object.keys(manifest.exports)).toEqual([".", ...Object.keys(subpaths).map((path) => `./${path}`)]);
    for (const path of Object.keys(subpaths)) {
      const { types, ...conditions } = manifest.exports[`./${path}`];
      const source = join(SOURCE, `${path}.ts`);
      expect(Object.keys(conditions)).toEqual(["react-native", "import", "require", "default"]);
      for (const file of Object.values<string>(conditions)) expect(join(PACKAGE, file)).toBe(source);

      const folder = read(`${path}/package.json`);
      expect(join(PACKAGE, path, folder.main)).toBe(source);
      expect(join(PACKAGE, path, folder["react-native"])).toBe(source);
      expect(join(PACKAGE, path, folder.types)).toBe(join(PACKAGE, types));
      expect(manifest.files).toContain(path);
    }
  });

  it("share one context, so children work in a chart from another import", async () => {
    const data = [1, 2, 3].map((time) => ({ time, value: time }));
    const line = { from: { time: 1, value: 1 }, to: { time: 2, value: 2 } };
    const Rendered = jest.fn(() => null);
    const children = (
      <>
        <indicators.Rsi period={2} />
        <root.MovingAverage period={2} />
        <drawings.TrendLine {...line} />
        <root.TrendLine {...line} />
        <Rendered />
      </>
    );
    await render(
      <chart.LiveChart data={makeMutable(data)} value={makeMutable(3)}>{children}</chart.LiveChart>,
    );
    expect(Rendered).toHaveBeenCalled();
    Rendered.mockClear();
    const lines = makeMutable<SeriesConfig[]>([{ id: "a", data, value: 3, color: "red" }]);
    await render(<series.LiveChartSeries series={lines}>{children}</series.LiveChartSeries>);
    expect(Rendered).toHaveBeenCalled();
    // The same children need the chart around them.
    jest.spyOn(console, "error").mockImplementation(() => {});
    await expect(render(<indicators.Rsi period={2} />)).rejects.toThrow();
    await expect(render(<drawings.TrendLine {...line} />)).rejects.toThrow();
  });
});
