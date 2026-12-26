import { act, renderHook } from "@testing-library/react-native";
import { AppState } from "react-native";

import { useHyperliquid } from "../../demo-lib/useHyperliquid";
import type { Interval } from "../../demo-lib/hyperliquid";

const NOW = 1_800_000_000_000;

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  static get last() {
    return FakeSocket.all[FakeSocket.all.length - 1];
  }
  readyState = 0;
  sent: string[] = [];
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onerror?: () => void;
  onclose?: () => void;
  constructor() {
    FakeSocket.all.push(this);
  }
  send(text: string) {
    this.sent.push(text);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  receive(channel: string, data?: unknown) {
    this.onmessage?.({ data: JSON.stringify({ channel, data }) });
  }
}

const wire = (minutesAgo: number, close: number, coin = "BTC") => ({
  t: NOW - minutesAgo * 60_000, s: coin, i: "1m",
  o: "100", h: "120", l: "90", c: String(close), v: "2.5",
});
const trade = (secondsAgo: number, price: number, coin = "BTC") => ({
  coin, px: String(price), time: NOW - secondsAgo * 1000,
});

let history: object[];
let isServerUp: boolean;
let changeAppState: (state: string) => void;
const originalSocket = global.WebSocket;
const originalFetch = global.fetch;

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  FakeSocket.all = [];
  history = [wire(3, 101), wire(2, 102), wire(1, 103)];
  isServerUp = true;
  global.WebSocket = FakeSocket as never;
  global.fetch = jest.fn(async () => ({ ok: isServerUp, status: 500, json: async () => history })) as never;
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    changeAppState = listener as never;
    return { remove: jest.fn() } as never;
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  global.WebSocket = originalSocket;
  global.fetch = originalFetch;
});

const start = (coin = "BTC") =>
  renderHook(({ coin, interval }: { coin: string; interval: Interval }) => useHyperliquid(coin, interval), {
    initialProps: { coin, interval: "1m" as Interval },
  });
const advance = (ms: number) => act(async () => jest.advanceTimersByTimeAsync(ms));

it("joins candle history and live messages, whichever comes first", async () => {
  const { result } = await start();
  // Arrives before the history request is answered.
  await act(async () => {
    FakeSocket.last.open();
    FakeSocket.last.receive("trades", [trade(5, 104), trade(4, 105)]);
  });
  expect(FakeSocket.last.sent.map((text) => JSON.parse(text).subscription.type)).toEqual([
    "candle", "trades", "activeAssetCtx",
  ]);
  await advance(0);
  expect(result.current).toMatchObject({ status: "live", isLoaded: true });
  expect(result.current.candles.get().map((c) => c.close)).toEqual([101, 102]);
  expect(result.current.liveCandle.get()).toMatchObject({ close: 103, volume: 2.5 });
  expect(result.current.ticks.get().map((p) => p.value)).toEqual([101, 102, 104, 105]);
  expect(result.current.value.get()).toBe(105);
});

it("moves the forming candle, starts the next one and corrects a finished one", async () => {
  const { result } = await start();
  await advance(0);
  const finished = result.current.candles.get();
  FakeSocket.last.receive("candle", wire(1, 110));
  expect(result.current.liveCandle.get()?.close).toBe(110);
  expect(result.current.candles.get()).toBe(finished);

  FakeSocket.last.receive("candle", wire(0, 111));
  expect(result.current.candles.get().map((c) => c.close)).toEqual([101, 102, 110]);
  FakeSocket.last.receive("candle", wire(1, 109));
  expect(result.current.candles.get().map((c) => c.close)).toEqual([101, 102, 109]);
  expect(result.current.liveCandle.get()?.close).toBe(111);
});

it("ignores repeated trades and messages for another coin", async () => {
  const { result } = await start();
  await advance(0);
  FakeSocket.last.receive("trades", [trade(5, 104)]);
  FakeSocket.last.receive("trades", [trade(9, 1), trade(5, 1), trade(1, 9, "ETH")]);
  FakeSocket.last.receive("candle", wire(0, 9, "ETH"));
  expect(result.current.value.get()).toBe(104);
  expect(result.current.liveCandle.get()?.close).toBe(103);
  FakeSocket.last.receive("activeAssetCtx", {
    coin: "BTC", ctx: { prevDayPx: "100", dayNtlVlm: "5000000", funding: "0.00001" },
  });
  expect(result.current.stats.get()).toEqual({ previousPrice: 100, volume: 5_000_000, funding: 0.00001 });
});

it("reconnects with growing pauses and fills the gap", async () => {
  const { result } = await start();
  await advance(0);
  isServerUp = false;
  await act(async () => FakeSocket.last.close());
  expect(result.current.status).toBe("reconnecting");
  await advance(1000);
  expect(FakeSocket.all).toHaveLength(2);
  await advance(1999);
  expect(FakeSocket.all).toHaveLength(2);
  isServerUp = true;
  history = [...history, wire(0, 120)];
  await advance(1);
  expect(FakeSocket.all).toHaveLength(3);
  expect(result.current.status).toBe("live");
  expect(result.current.candles.get()).toHaveLength(3);
  expect(result.current.value.get()).toBe(120);
});

it("pings a quiet connection and replaces a dead one", async () => {
  await start();
  await advance(0);
  FakeSocket.last.open();
  await advance(15_000);
  expect(FakeSocket.last.sent).toContain('{"method":"ping"}');
  FakeSocket.last.receive("pong");
  await advance(45_000);
  expect(FakeSocket.all).toHaveLength(1);
  await advance(20_000);
  expect(FakeSocket.all).toHaveLength(2);
});

it("closes in the background, on a new coin and on unmount", async () => {
  const { result, rerender, unmount } = await start();
  await advance(0);
  await act(async () => changeAppState("background"));
  expect(FakeSocket.last.readyState).toBe(3);
  await advance(60_000);
  expect(FakeSocket.all).toHaveLength(1);
  await act(async () => changeAppState("active"));
  expect(FakeSocket.all).toHaveLength(2);

  history = [wire(1, 7, "ETH")];
  await rerender({ coin: "ETH", interval: "1m" });
  expect(FakeSocket.all[1].readyState).toBe(3);
  await advance(0);
  expect(result.current.value.get()).toBe(7);

  await unmount();
  expect(FakeSocket.all.every((socket) => socket.readyState === 3)).toBe(true);
  await advance(60_000);
  expect(FakeSocket.all).toHaveLength(3);
});
