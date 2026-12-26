import { act, render } from "@testing-library/react-native";
import React from "react";
import { makeMutable, type SharedValue } from "react-native-reanimated";
import { LiveChart } from "../src/components/LiveChart";
import type { SingleEngineState } from "../src/core/useLiveChartEngine";
import type { LiveChartProps } from "../src/types";
import {
  installMapperRegistry,
  mapperRunsDuring,
  runMapperPass,
} from "./support/mapperRuns";

// Mappers a whole chart runs for one engine publish, with the real registry. On
// a phone each run is interpreted JS on the UI thread, every frame, per chart.
// Lower a ceiling when a change earns it; question a change that needs it raised.
let mockEngine: SingleEngineState;
let mockScrollMinTime: SharedValue<number>;
jest.mock("../src/hooks/usePanScroll", () => {
  const actual = jest.requireActual("../src/hooks/usePanScroll");
  return {
    ...actual,
    usePanScroll: (options: { minTime: SharedValue<number> }) => {
      mockScrollMinTime = options.minTime;
      return actual.usePanScroll(options);
    },
  };
});
jest.mock("../src/core/useLiveChartEngine", () => {
  const actual = jest.requireActual("../src/core/useLiveChartEngine");
  return {
    ...actual,
    useLiveChartEngine: (...args: unknown[]) =>
      (mockEngine = actual.useLiveChartEngine(...args)),
  };
});
installMapperRegistry();

const points = Array.from({ length: 50 }, (_, i) => ({
  time: 950 + i,
  value: 10 + Math.sin(i),
}));

async function mount(props: Partial<LiveChartProps> = {}) {
  const data = makeMutable(points);
  const value = makeMutable(10);
  const chart = (extra: Partial<LiveChartProps>) => (
    <LiveChart data={data} value={value} nowOverride={1000} {...extra} />
  );
  const view = await render(chart(props));
  await act(async () => {
    mockEngine.canvasWidth.set(400);
    mockEngine.canvasHeight.set(300);
    mockEngine.displayMin.set(8);
    mockEngine.displayMax.set(12);
    runMapperPass(100);
  });
  return (next: Partial<LiveChartProps>) => view.rerender(chart(next));
}

function runsPerPublish() {
  const step = (sv: { get: () => number; set: (v: number) => void }) => {
    // A label fade the last step started would count here.
    runMapperPass(100);
    return mapperRunsDuring(() => sv.set(sv.get() + 0.5));
  };
  return {
    clock: step(mockEngine.timestamp),
    value: step(mockEngine.displayValue),
    range: step(mockEngine.displayMax),
  };
}

it("runs nothing for thresholds, reference lines or scrub options a chart doesn't use", async () => {
  await mount();
  const { clock, value, range } = runsPerPublish();
  expect(clock).toBeLessThanOrEqual(14);
  expect(value).toBeLessThanOrEqual(21);
  expect(range).toBeLessThanOrEqual(24);
});

it("connects a threshold that is turned on later", async () => {
  const update = await mount();
  // The chart's height: a range step can also start a grid label's fade.
  const resized = () =>
    mapperRunsDuring(() => mockEngine.canvasHeight.set(mockEngine.canvasHeight.get() + 1));
  const [off, price] = [resized(), runsPerPublish().value];
  await update({ threshold: { value: makeMutable(10), fill: true } });
  await act(async () => runMapperPass(5));
  expect(resized()).toBeGreaterThan(off);
  // A fixed level has nothing to do for a new live price.
  expect(runsPerPublish().value).toBe(price);
  await update({});
  await act(async () => runMapperPass(5));
  expect(resized()).toBe(off);
});

it("sees history trimmed in place at once, with nothing else moving", async () => {
  const history = makeMutable(points.slice());
  await mount({ data: history });
  expect(mockScrollMinTime.get()).toBe(950);
  history.modify((current) => {
    "worklet";
    current.splice(0, 10);
    return current;
  });
  expect(mockScrollMinTime.get()).toBe(960);
});
