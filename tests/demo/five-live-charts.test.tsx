import { act, fireEvent, render } from "@testing-library/react-native";
import type { ReactNode } from "react";
import FiveLiveChartsScreen from "../../app/demo/five-live-charts";

let mockFrame: (info: { timeSincePreviousFrame: number | null }) => void;
jest.mock("react-native-reanimated", () => ({
  ...jest.requireActual("react-native-reanimated"),
  useAnimatedProps: (updater: () => object) => updater(),
  useFrameCallback: (callback: typeof mockFrame) => {
    mockFrame = callback;
  },
}));

jest.mock("../../demo-lib/DemoScreen", () => ({
  DemoScreen: ({ pinned, chart, children }: Record<string, ReactNode>) => (
    <>
      {pinned}
      {chart}
      {children}
    </>
  ),
}));

jest.mock("react-native-livechart", () => {
  const { View } = require("react-native");
  return { LiveChart: (props: object) => <View {...props} testID="chart" /> };
});

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const advance = (ms: number) => act(() => jest.advanceTimersByTime(ms));

/** A leaked feed or frame loop would schedule itself again and keep appending. */
async function expectNoLoops(feeds: { data: { get: () => unknown[] } }[] = []) {
  const timeouts = jest.spyOn(global, "setTimeout");
  const frames = jest.spyOn(global, "requestAnimationFrame");
  const before = feeds.map((c) => c.data.get().length);
  await advance(2000);
  expect(timeouts).not.toHaveBeenCalled();
  expect(frames).not.toHaveBeenCalled();
  expect(feeds.map((c) => c.data.get().length)).toEqual(before);
  timeouts.mockRestore();
  frames.mockRestore();
}

it("mounts five independent feeds and follows the count, mode and pause controls", async () => {
  const screen = await render(<FiveLiveChartsScreen />);
  const charts = () => screen.queryAllByTestId("chart").map((c) => c.props);
  const lengths = (feeds = charts()) => feeds.map((c) => c.data.get().length);
  const ticking = async (feeds = charts()) => {
    const before = lengths(feeds);
    await advance(2000);
    return lengths(feeds).filter((n, i) => n > before[i]).length;
  };

  expect(charts()).toHaveLength(5);
  expect(new Set(charts().map((c) => c.data)).size).toBe(5);
  expect(new Set(charts().map((c) => c.accentColor)).size).toBe(5);
  expect(lengths()).toEqual([1200, 1200, 1200, 1200, 1200]);
  expect(charts().every((c) => c.mode === "line")).toBe(true);
  expect(await ticking()).toBe(5);

  await fireEvent.press(screen.getByText("Candle"));
  expect(charts().every((c) => c.mode === "candle")).toBe(true);
  expect(charts().every((c) => c.candles.get().length > 30)).toBe(true);

  // Removed charts must take their feed timers with them.
  const five = charts();
  await fireEvent.press(screen.getByText("1 chart"));
  expect(charts()).toHaveLength(1);
  expect(await ticking(five)).toBe(1);
  await fireEvent.press(screen.getByText("3 charts"));
  expect(charts()).toHaveLength(3);
  expect(await ticking()).toBe(3);
  await fireEvent.press(screen.getByText("5 charts"));
  expect(charts()).toHaveLength(5);
  expect(await ticking()).toBe(5);

  await fireEvent.press(screen.getByText("10 charts"));
  expect(charts()).toHaveLength(10);
  await fireEvent.press(screen.getByText("5 charts"));

  // Says how many charts did work, and hands the switch to every chart.
  expect(charts().every((c) => c.pauseOffscreen === true)).toBe(true);
  charts().slice(0, 2).forEach((c) => c.debugFrameStats.set({ frames: 60, published: 60, skipped: 0 }));
  await advance(1000);
  expect(screen.getByText("2 of 5 charts running")).toBeTruthy();
  await fireEvent.press(screen.getByText("Pause off screen"));
  expect(charts().every((c) => c.pauseOffscreen === false)).toBe(true);
  await fireEvent.press(screen.getByText("Count running"));
  expect(screen.queryByText(/charts running/)).toBeNull();
  expect(charts().every((c) => c.debugFrameStats === undefined)).toBe(true);

  await fireEvent.press(screen.getByText("Pause"));
  expect(await ticking()).toBe(0);
  await fireEvent.press(screen.getByText("Resume"));
  expect(await ticking()).toBe(5);

  await fireEvent.press(screen.getByText("Line"));
  expect(charts().every((c) => c.mode === "line")).toBe(true);

  const mounted = charts() as Parameters<typeof expectNoLoops>[0];
  await screen.unmount();
  await expectNoLoops(mounted);
});

it("publishes frame statistics about once a second and clears them on reset", async () => {
  const screen = await render(<FiveLiveChartsScreen />);
  const text = () =>
    ["ui", "js"]
      .map((line) => screen.getByTestId(`frame-meter-${line}`).props.text as string)
      .join(" | ");
  const frames = async (delta: number, times: number) => {
    await act(() => {
      for (let i = 0; i < times; i++) mockFrame({ timeSincePreviousFrame: delta });
    });
    // Jest evaluates animated props during render only.
    await screen.rerender(<FiveLiveChartsScreen />);
  };

  await act(() => mockFrame({ timeSincePreviousFrame: null }));
  await frames(20, 49);
  expect(text()).toContain("Collecting");
  await frames(20, 1);
  expect(text()).toContain("UI 50.0 fps · worst 20.0 ms · dropped 0");

  await act(() => jest.advanceTimersByTime(1500));
  await frames(100, 1);
  expect(text()).toContain("UI 50.0 fps");
  await frames(100, 9);
  expect(text()).toContain("worst 100.0 ms");
  expect(text()).toMatch(/JS \d+ fps/);

  await fireEvent.press(screen.getByText("Reset stats"));
  await screen.rerender(<FiveLiveChartsScreen />);
  expect(text()).toContain("Collecting");
  await frames(20, 50);
  expect(text()).toContain("worst 20.0 ms · dropped 0");

  await screen.unmount();
  await expectNoLoops();
});

it("links the charts until told not to", async () => {
  const screen = await render(<FiveLiveChartsScreen />);
  const charts = () => screen.getAllByTestId("chart").map((c) => c.props);
  const shared = () =>
    charts().map((c) => [c.viewport?.end, c.viewport?.window, c.yRangeScale, c.scrub.sharedTime]);
  for (const values of shared()) {
    expect(values).not.toContain(undefined);
    values.forEach((value, i) => expect(value).toBe(shared()[0][i]));
  }
  // Easing and gliding back are each chart's own, and would leave the others behind.
  expect(charts().every((c) => c.viewport.windowSmoothing === false && !c.returnToLive)).toBe(true);
  // One time axis serves all of them.
  expect(charts().map((c) => c.xAxis)).toEqual([false, false, false, false, true]);
  // Every plot is equally tall, and any reset button in view brings all of them back.
  expect(new Set(charts().map((c) => c.minHeight - (c.xAxis ? 28 : 0))).size).toBe(1);
  expect(charts().every((c) => c.resetButton)).toBe(true);
  // There is history to scroll into.
  expect(charts()[0].data.get().length).toBeGreaterThan(2 * charts()[0].timeWindow);

  await fireEvent.press(screen.getByText("Linked"));
  expect(shared().flat().every((value) => value === undefined)).toBe(true);
  expect(charts().every((c) => c.xAxis && c.resetButton && c.zoom && c.timeScroll)).toBe(true);
  await screen.unmount();
});
