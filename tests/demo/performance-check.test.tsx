import { act, fireEvent, render } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { AppState } from "react-native";
import PerformanceCheckScreen from "../../app/demo/performance-check";

const mockFrames = new Set<(info: { timeSincePreviousFrame: number | null }) => void>();
jest.mock("react-native-reanimated", () => {
  const { useEffect } = require("react");
  return {
    ...jest.requireActual("react-native-reanimated"),
    useAnimatedProps: (updater: () => object) => updater(),
    useFrameCallback: (callback: (info: { timeSincePreviousFrame: number | null }) => void) => {
      useEffect(() => {
        mockFrames.add(callback);
        return () => mockFrames.delete(callback);
      });
    },
  };
});
const mockKeepAwake = jest.fn();
jest.mock("expo-keep-awake", () => ({ useKeepAwake: () => mockKeepAwake() }));
jest.mock("../../demo-lib/DemoScreen", () => ({
  DemoScreen: ({ chart, children }: { chart: ReactNode; children: ReactNode }) => (
    <>
      {chart}
      {children}
    </>
  ),
}));
jest.mock("react-native-livechart", () => {
  const { View } = require("react-native");
  return {
    LiveChart: (props: object) => <View {...props} testID="chart" />,
    MovingAverage: () => <View testID="average" />,
    Rsi: () => <View testID="rsi" />,
    TrendLine: () => <View testID="line" />,
  };
});

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  mockKeepAwake.mockClear();
});

const frames = (seconds: number, deltaMs = 1000 / 60) =>
  act(() => {
    for (let i = 0; i < (seconds * 1000) / deltaMs; i++) {
      for (const frame of mockFrames) frame({ timeSincePreviousFrame: deltaMs });
    }
    jest.advanceTimersByTime(20); // hands the result to the JS thread
  });

it("runs five charts, reports every minute, and can run again", async () => {
  const screen = await render(<PerformanceCheckScreen />);
  const charts = () => screen.queryAllByTestId("chart");
  expect(charts()).toHaveLength(5);
  expect(screen.getAllByTestId("average")).toHaveLength(5);
  expect(screen.getAllByTestId("rsi")).toHaveLength(1);
  expect(screen.getAllByTestId("line")).toHaveLength(1);
  // What is done to one is done to all.
  expect(new Set(charts().map((c) => c.props.viewport)).size).toBe(1);
  expect(new Set(charts().map((c) => c.props.scrub.sharedTime)).size).toBe(1);

  await fireEvent.press(screen.getByText("Start the 5-minute test"));
  await frames(3.1);
  await frames(240);
  expect(charts()).toHaveLength(5);
  await frames(61, 1000 / 30);

  // The charts are gone, so the report doesn't keep the phone busy.
  expect(charts()).toHaveLength(0);
  expect(mockFrames.size).toBe(0);
  screen.getByText(/The last minute was \d+% slower/);
  screen.getByText(/Minute 1: 60\.0 fps · 0\.0% missed/);
  screen.getByText(/Minute 5: 30\.\d fps/);
  screen.getByText(/60 Hz screen/);

  await fireEvent.press(screen.getByText("Run again"));
  expect(charts()).toHaveLength(5);
  expect(screen.queryByText(/Minute 1/)).toBeNull();
});

it("costs nothing until a test starts, and lets paused charts rest", async () => {
  const screen = await render(<PerformanceCheckScreen />);
  expect(mockFrames.size).toBe(0);
  expect(mockKeepAwake).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText("Pause prices"));
  for (const { props } of screen.getAllByTestId("chart")) {
    expect(props).toMatchObject({ paused: true, autoSleep: true });
  }
  // A test always runs on live prices, with the display on.
  await fireEvent.press(screen.getByText("Start the 5-minute test"));
  expect(screen.getAllByTestId("chart")[0].props.paused).toBe(false);
  expect(mockKeepAwake).toHaveBeenCalled();
});

it("stops early on request, and gives up when the app leaves the screen", async () => {
  const listen = jest.spyOn(AppState, "addEventListener");
  const screen = await render(<PerformanceCheckScreen />);
  await fireEvent.press(screen.getByText("Start the 5-minute test"));
  await frames(70);
  await fireEvent.press(screen.getByText("Stop"));
  screen.getByText(/Stopped early/);
  expect(screen.queryByText(/Minute 3/)).toBeNull();

  await fireEvent.press(screen.getByText("Run again"));
  await frames(70);
  await act(() => listen.mock.calls.at(-1)![1]("background"));
  expect(screen.queryByText(/Minute 1/)).toBeNull();
  expect(mockFrames.size).toBe(0);
  listen.mockRestore();
});
