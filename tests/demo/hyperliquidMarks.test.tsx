import { act, fireEvent, render, renderHook } from "@testing-library/react-native";
import * as Haptics from "expo-haptics";
import { Children, Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import type { HorizontalLineProps, LiveChartProps, ReferenceLine, TrendLineProps } from "react-native-livechart";

import HyperliquidScreen from "../../app/demo/hyperliquid";
import { useHyperliquidMarks, type Mark } from "../../demo-lib/hyperliquidMarks";
import { installMapperRegistry } from "../../packages/react-native-livechart/tests/support/mapperRuns";

// The real chart and feed: only the server and the phone's disk are made up.
installMapperRegistry();
const mockProps = jest.fn();
jest.mock("react-native-livechart", () => {
  const actual = jest.requireActual("react-native-livechart");
  return {
    ...actual,
    LiveChart: (props: object) => {
      mockProps(props);
      return <actual.LiveChart {...props} />;
    },
  };
});
jest.mock("../../demo-lib/DemoScreen", () => ({
  DemoScreen: ({ pinned, chart, children }: Record<string, ReactNode>) => <>{pinned}{chart}{children}</>,
}));
jest.mock("expo-haptics", () => ({
  notificationAsync: jest.fn(async () => {}), NotificationFeedbackType: { Warning: "warning" },
}));
const mockDisk = new Map<string, string>();
let mockIsFull = false;
jest.mock("expo-file-system", () => ({
  Paths: { document: "documents" },
  File: class {
    path: string;
    constructor(...parts: string[]) {
      this.path = parts.join("/");
    }
    get exists() {
      return mockDisk.has(this.path);
    }
    textSync() {
      return mockDisk.get(this.path);
    }
    write(text: string) {
      if (mockIsFull) throw new Error("No room");
      mockDisk.set(this.path, text);
    }
  },
}));

const FILE = "documents/hyperliquid-marks.json";
const NOW = 1_800_000_000_000;
const SECONDS = { "1m": 60, "5m": 300, "1d": 86_400 } as Record<string, number>;
const onDisk = (): Record<string, Mark[]> => JSON.parse(mockDisk.get(FILE) ?? "{}");

let socket: { onopen?: () => void; onmessage?: (event: { data: string }) => void; onclose?: () => void };
/** By coin: the close of the last candle, and before it of the finished ones. */
let prices: Record<string, number>;
let finished: number;
/** Requests wait here while the server is slow. */
let held: (() => void)[] | null;
let clock: number;
const originalSocket = global.WebSocket;
const originalFetch = global.fetch;

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  prices = { BTC: 50_000, ETH: 3000 };
  finished = 1;
  held = null;
  clock = NOW;
  mockIsFull = false;
  mockProps.mockClear();
  jest.mocked(Haptics.notificationAsync).mockClear();
  global.WebSocket = class {
    static OPEN = 1;
    constructor() {
      socket = this as never;
    }
    send() {}
    close() {}
  } as never;
  global.fetch = jest.fn(async (_url, { body }) => {
    const { coin, interval, startTime, endTime } = JSON.parse(body).req;
    await new Promise<void>((resolve) => (held ? held.push(resolve) : resolve()));
    // A page of older candles: none.
    if (endTime < NOW - 60_000) return { ok: true, json: async () => [] };
    const from = Math.max(startTime, endTime - 3 * SECONDS[interval] * 1000);
    const rows = Array.from({ length: 4 }, (_, i) => {
      const price = String(prices[coin] * (i === 3 ? 1 : finished));
      return { t: Math.round(from + (i * (endTime - from)) / 3), s: coin, i: interval, o: price, h: price, l: price, c: price, v: "1" };
    });
    return { ok: true, json: async () => rows };
  }) as never;
});
afterEach(async () => {
  // They outlive the screen, so take them away for the next test.
  for (const coin of ["BTC", "ETH"]) {
    const { result } = await renderHook(() => useHyperliquidMarks(coin));
    await act(async () => result.current[1](() => []));
  }
  jest.useRealTimers();
  global.WebSocket = originalSocket;
  global.fetch = originalFetch;
});

const advance = (ms = 0) => act(async () => jest.advanceTimersByTimeAsync(ms));
const answer = () => act(async () => {
  held?.forEach((go) => go());
  held = null;
  await jest.advanceTimersByTimeAsync(0);
});
const trade = (price: number, coin = "BTC") => act(async () => {
  clock += 1000;
  socket.onmessage!({ data: JSON.stringify({ channel: "trades", data: [{ coin, px: String(price), time: clock }] }) });
  await jest.advanceTimersByTimeAsync(0);
});

const props = (): LiveChartProps => mockProps.mock.lastCall![0];
const alerts = () => props().referenceLines as ReferenceLine[];
function flat(node: ReactNode): ReactElement<TrendLineProps & HorizontalLineProps>[] {
  return Children.toArray(node).flatMap((child) =>
    !isValidElement<{ children?: ReactNode }>(child) ? [] : child.type === Fragment ? flat(child.props.children) : [child as never]);
}
const drawings = () =>
  flat(props().children).filter(({ type }) => /Line$|Fibonacci/.test((type as { name: string }).name));

async function open() {
  const screen = await render(<HyperliquidScreen />);
  await advance();
  const press = async (label: string) => {
    await fireEvent.press(screen.getByText(label));
    await advance();
  };
  const told = () => screen.queryAllByRole("alert").map((row) => row.queryAll((node) => node.type === "Text")[0].children.join(""));
  return { ...screen, press, told };
}
const ends = { from: { time: NOW / 1000 - 120, value: 49_900 }, to: { time: NOW / 1000 - 60, value: 50_100 } };

describe("price alerts", () => {
  it("adds one near the price with a tap, tells each crossing once and forgets it after a while", async () => {
    const screen = await open();
    await screen.press("+ Alert");
    expect(alerts()).toMatchObject([{ value: 50_025, draggable: true, snap: 1 }]);
    await trade(50_010);
    expect(screen.told()).toEqual([]);
    await trade(50_030);
    expect(screen.told()).toEqual(["BTC rose above 50,025, now 50,030"]);
    await trade(50_040);
    await trade(50_025);
    await trade(50_030);
    expect(Haptics.notificationAsync).toHaveBeenCalledTimes(1);
    await trade(50_020);
    expect(screen.told()).toEqual(["BTC fell below 50,025, now 50,020"]);
    await advance(8000);
    expect(screen.told()).toEqual([]);
  });

  it("doesn't fire for a line that is moved, and saves where it was dropped", async () => {
    const screen = await open();
    await screen.press("+ Alert");
    await act(async () => alerts()[0].onCommit!(49_980.000000001));
    expect(alerts()[0].value).toBe(49_980);
    expect(onDisk().BTC).toMatchObject([{ tool: "alert", price: 49_980 }]);
    await trade(49_990);
    expect(screen.told()).toEqual([]);
    await trade(49_970);
    expect(screen.told()).toEqual(["BTC fell below 49,980, now 49,970"]);
  });

  it("is deleted after a tap on its tag, and its message goes with a tap", async () => {
    const screen = await open();
    await screen.press("+ Alert");
    await trade(50_030);
    await screen.press("BTC rose above 50,025, now 50,030");
    expect(screen.told()).toEqual([]);
    await act(async () => props().onReferenceLinePress!(alerts()[0], 0));
    await screen.press("Delete alert");
    expect(alerts()).toEqual([]);
    expect(onDisk().BTC).toEqual([]);
  });

  it("puts the next one beside the first, in the coin's own price steps", async () => {
    const screen = await open();
    prices.ETH = 3000.4;
    await screen.press("ETH");
    await screen.press("+ Alert");
    await screen.press("+ Alert");
    expect(alerts().map(({ value, snap }) => [value, snap])).toEqual([[3001.9, 0.1], [3003.4, 0.1]]);
  });

  it("isn't set off by another coin's price, there and back, also before that one has loaded", async () => {
    const screen = await open();
    await screen.press("+ Alert");
    await screen.press("ETH");
    expect(alerts()).toEqual([]);
    await screen.press("+ Alert");
    await trade(3000.5, "ETH");
    await screen.press("BTC");
    await trade(50_001);
    expect(alerts()).toHaveLength(1);

    held = [];
    await screen.press("ETH");
    await screen.press("BTC");
    // It showed BTC before, but there is no price of it yet.
    expect(alerts()).toEqual([]);
    expect(props().loading).toBe(true);
    await answer();
    await trade(50_002);
    expect(screen.told()).toEqual([]);
    expect(Haptics.notificationAsync).not.toHaveBeenCalled();
    await trade(50_030);
    expect(screen.told()).toEqual(["BTC rose above 50,025, now 50,030"]);
  });

  it("goes on through a change of interval: old closes don't count, a crossing meanwhile does", async () => {
    const screen = await open();
    await screen.press("+ Alert");
    // Yesterday closed far above the alert.
    finished = 1.02;
    await screen.press("1d");
    await screen.press("Live trades");
    await screen.press("Candles");
    expect(Haptics.notificationAsync).not.toHaveBeenCalled();

    held = [];
    await screen.press("5m");
    prices.BTC = 50_100;
    expect(alerts()).toHaveLength(1);
    await answer();
    expect(screen.told()).toEqual(["BTC rose above 50,025, now 50,100"]);
    expect(Haptics.notificationAsync).toHaveBeenCalledTimes(1);
  });

  it("tells once after a break what was crossed in it", async () => {
    const screen = await open();
    await screen.press("+ Alert");
    prices.BTC = 50_090;
    finished = 0.9;
    await act(async () => socket.onclose!());
    await advance(1000);
    expect(screen.told()).toEqual(["BTC rose above 50,025, now 50,090"]);
    await trade(50_095);
    await act(async () => socket.onclose!());
    await advance(1000);
    expect(Haptics.notificationAsync).toHaveBeenCalledTimes(1);
  });
});

describe("drawings", () => {
  it("keeps what was drawn for each coin, through intervals and on disk", async () => {
    const screen = await open();
    await screen.press("Trend line");
    expect(screen.getByText("Drag on the chart to draw the line")).toBeTruthy();
    await act(async () => drawings()[0].props.onChange!(ends));
    // Ready to be adjusted. Then it lets a scroll through.
    expect(drawings()[0].props).toMatchObject({ ...ends, selected: true, onChange: expect.any(Function) });
    await screen.press("Done");
    expect(drawings()[0].props).toMatchObject({ ...ends, selected: false, onChange: undefined });
    await screen.press("Level");
    await act(async () => (drawings()[1].props as HorizontalLineProps).onChange!(50_050));
    expect(onDisk().BTC).toMatchObject([{ tool: "trend", ends }, { tool: "level", price: 50_050 }]);

    await screen.press("ETH");
    expect(drawings().length).toBe(0);
    await screen.press("Fibonacci");
    await act(async () => drawings()[0].props.onChange!(ends));
    expect(Object.values(onDisk()).map((marks) => marks.length)).toEqual([2, 1]);
    await screen.press("BTC");
    await screen.press("5m");
    expect(drawings().map(({ type }) => (type as { name: string }).name)).toEqual(["TrendLine", "HorizontalLine"]);

    // Leaving the screen and coming back.
    await screen.unmount();
    const again = await open();
    expect(drawings().length).toBe(2);
    await act(async () => drawings()[1].props.onPress!());
    await again.press("Delete level");
    expect(onDisk().BTC).toHaveLength(1);
  });

  it("puts a tool away when it is pressed again, or another coin is picked", async () => {
    const screen = await open();
    await screen.press("Trend line");
    await screen.press("Trend line");
    expect(drawings().length).toBe(0);
    await screen.press("Fibonacci");
    expect(drawings().length).toBe(1);
    await screen.press("ETH");
    expect(props().loading).toBe(false);
    expect(drawings().length).toBe(0);
  });

  it("gives what comes late to the coin it was drawn on", async () => {
    const screen = await open();
    await screen.press("+ Alert");
    const dropAlert = alerts()[0].onCommit!;
    await screen.press("Trend line");
    const finish = drawings()[0].props.onChange!;
    await screen.press("ETH");
    await screen.press("+ Alert");
    const before = onDisk().ETH;
    await act(async () => {
      dropAlert(50_077);
      finish(ends);
    });
    expect(onDisk().ETH).toEqual(before);
    expect(drawings().length).toBe(0);
    expect(onDisk().BTC).toMatchObject([{ price: 50_077 }, { tool: "trend", ends }]);
    const ids = Object.values(onDisk()).flat().map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("the file", () => {
  /** As after a restart: nothing in memory. */
  async function restart() {
    let fresh!: typeof import("../../demo-lib/hyperliquidMarks");
    const react = jest.requireActual("react");
    jest.isolateModules(() => {
      jest.doMock("react", () => react);
      fresh = jest.requireActual("../../demo-lib/hyperliquidMarks");
    });
    return renderHook(() => fresh.useHyperliquidMarks("BTC"));
  }
  const mark: Mark = { id: "7", tool: "level", price: 1 };

  it("brings the marks back after a restart", async () => {
    const { result } = await restart();
    await act(async () => result.current[1](() => [mark]));
    expect((await restart()).result.current[0]).toEqual([mark]);
  });

  it("starts empty from a broken file, and works without room for one", async () => {
    mockDisk.set(FILE, '{"BTC":[{"id"');
    const { result } = await restart();
    expect(result.current[0]).toEqual([]);
    mockIsFull = true;
    await act(async () => result.current[1](() => [mark]));
    expect(result.current[0]).toEqual([mark]);
  });
});
