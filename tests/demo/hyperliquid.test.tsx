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

it("keeps the closes for the line view, and trades on top of them", async () => {
  const { result } = await start();
  await advance(0);
  const minute = (minutesAgo: number) => NOW / 1000 - minutesAgo * 60;
  expect(result.current.closes.get()).toEqual([
    { time: minute(2), value: 101 }, { time: minute(1), value: 102 },
  ]);
  FakeSocket.last.receive("trades", [trade(5, 104)]);
  FakeSocket.last.receive("candle", wire(0, 111));
  FakeSocket.last.receive("candle", wire(2, 90));
  expect(result.current.closes.get().map((p) => p.value)).toEqual([101, 90, 103]);
  expect(result.current.ticks.get().map((p) => p.value)).toEqual([101, 102, 104]);
});

it("gives trades older than a quarter of an hour up for their closes", async () => {
  const { result } = await start();
  await advance(0);
  FakeSocket.last.receive("trades", [trade(30, 201), trade(20, 202)]);
  await advance(16 * 60_000);
  FakeSocket.last.receive("trades", [trade(-15 * 60, 203)]);
  FakeSocket.last.receive("candle", wire(-16, 105));
  expect(result.current.ticks.get().map((p) => p.value)).toEqual([101, 102, 103, 203]);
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

describe("older candles", () => {
  /** The server's candles by the minute, like Hyperliquid's: both ends included, the start rounded down. */
  let stored: Map<number, ReturnType<typeof wire>>;
  let pages: { req: { startTime: number; endTime: number }; answer: (ok?: boolean) => Promise<void>; signal: AbortSignal }[];
  let isAnswerHere: boolean;
  const MINUTE = 60_000;

  beforeEach(() => {
    stored = new Map(Array.from({ length: 5000 }, (_, i) => [NOW - i * MINUTE, { ...wire(0, 1000 + i), t: NOW - i * MINUTE }]));
    pages = [];
    isAnswerHere = false;
    global.fetch = jest.fn((_url, { body, signal }) => {
      const { req } = JSON.parse(body);
      return new Promise((resolve, reject) => {
        // An answer that is already here comes, cancelled or not.
        if (!isAnswerHere) signal.addEventListener("abort", () => reject(new Error("aborted")));
        pages.push({
          req, signal,
          answer: (ok = true) => act(async () => {
            const from = Math.floor(req.startTime / MINUTE) * MINUTE;
            const rows = [...stored.values()].filter(({ t }) => t >= from && t <= req.endTime).sort((a, b) => a.t - b.t);
            resolve({ ok, status: 429, json: async () => rows.map((row) => ({ ...row, s: req.coin })) });
          }),
        });
      });
    }) as never;
  });

  /** A window of so many minutes that starts so many before now. */
  const range = (startsAgo: number, minutes: number, following = false) =>
    ({ startSec: NOW / 1000 - startsAgo * 60, endSec: NOW / 1000 - (startsAgo - minutes) * 60, following });
  type Hook = Awaited<ReturnType<typeof start>>;
  const show = ({ result }: Hook, ...args: Parameters<typeof range>) =>
    act(async () => result.current.handleVisibleRange(range(...args)));
  const times = ({ result }: Hook) => [...result.current.candles.get(), result.current.liveCandle.get()!].map(({ time }) => time * 1000);
  async function open() {
    const hook = await start();
    await pages[0].answer();
    return hook;
  }

  it("loads page after page while scrolling back, up to the start, without a gap or a repeat", async () => {
    const hook = await open();
    expect(hook.result.current.candles.get()).toHaveLength(500);
    await show(hook, 440, 50);
    expect(pages).toHaveLength(1);
    let left = 440;
    while (hook.result.current.historyState !== "start") {
      left = Math.min(left + 45, times(hook).length - 1);
      await show(hook, left, 50);
      if (hook.result.current.historyState === "loading") {
        await show(hook, left + 1, 50);
        await pages[pages.length - 1].answer();
      }
    }
    expect(times(hook)).toEqual([...stored.keys()].reverse());
    // Ten of 500 (the first has 501), and the empty one that ends it.
    expect(pages).toHaveLength(11);
    expect(hook.result.current.closes.get().map(({ time }) => time - 60)).toEqual(
      hook.result.current.candles.get().map(({ time }) => time));
    expect(hook.result.current.ticks.get()).toHaveLength(4999);

    // Nothing more to ask for, and no sign far from the start.
    await show(hook, 300, 50);
    expect(hook.result.current.historyState).toBe("idle");
    await show(hook, 4999, 50);
    expect(hook.result.current.historyState).toBe("start");
    expect(pages).toHaveLength(11);
  });

  it("keeps the finished list while the forming candle moves", async () => {
    const hook = await open();
    await show(hook, 500, 50);
    await pages[1].answer();
    const before = hook.result.current.candles.get();
    FakeSocket.last.receive("candle", wire(0, 1));
    expect(hook.result.current.candles.get()).toBe(before);
    FakeSocket.last.receive("candle", wire(-1, 2));
    expect(hook.result.current.candles.get()).toHaveLength(1001);
  });

  it("asks for more than the chart shows, however far it is zoomed out", async () => {
    const hook = await open();
    await show(hook, 500, 480, true);
    const { startTime, endTime } = pages[1].req;
    expect((endTime + 1 - startTime) / MINUTE).toBeGreaterThanOrEqual(2 * 480);
    expect(endTime).toBe(NOW - 500 * MINUTE - 1);
    // A page that comes back short: the chart is still near its end, so it goes on by itself.
    stored.forEach((_, t) => { if (t < NOW - 700 * MINUTE) stored.delete(t); });
    await pages[1].answer();
    expect(pages).toHaveLength(3);
    await pages[2].answer();
    expect(hook.result.current.historyState).toBe("start");
    expect(times(hook)).toHaveLength(701);
  });

  it("waits for the next scroll after a failed page", async () => {
    const hook = await open();
    await show(hook, 500, 50);
    await pages[1].answer(false);
    expect(hook.result.current.historyState).toBe("failed");
    await show(hook, 500, 50);
    await advance(60_000);
    expect(pages).toHaveLength(2);
    await show(hook, 499, 50);
    expect(pages).toHaveLength(3);
    await pages[2].answer();
    expect(times(hook)).toHaveLength(1001);
    expect(hook.result.current.historyState).toBe("idle");
  });

  it("does not take the clock of a live chart for a scroll", async () => {
    const hook = await open();
    await show(hook, 500, 500, true);
    await pages[1].answer(false);
    await show(hook, 499, 500, true);
    expect(pages).toHaveLength(2);
    await show(hook, 499, 499, false);
    expect(pages).toHaveLength(3);
  });

  it("gives up on a page or a history that never comes", async () => {
    const hook = await open();
    await show(hook, 500, 50);
    await advance(15_000);
    expect(hook.result.current.historyState).toBe("failed");
    await show(hook, 499, 50);
    await pages[2].answer();
    // The time limit ends with the answer.
    await advance(15_000);
    expect(times(hook)).toHaveLength(1001);
    expect(hook.result.current.historyState).toBe("idle");

    await hook.rerender({ coin: "ETH", interval: "1m" });
    await advance(15_000);
    expect(hook.result.current.status).toBe("reconnecting");
    await advance(1000);
    await pages[pages.length - 1].answer();
    expect(hook.result.current.isLoaded).toBe(true);
  });

  it.each([true, false])("drops the page of the last market, and starts again on the next (its answer is here: %s)", async (isHere) => {
    const hook = await open();
    isAnswerHere = isHere;
    await show(hook, 500, 50);
    await hook.rerender({ coin: "ETH", interval: "1m" });
    expect(pages[1].signal.aborted).toBe(true);
    // The chart still reports where it was before the new candles are there.
    await show(hook, 500, 50);
    await pages[1].answer();
    expect(hook.result.current.candles.get()).toEqual([]);
    expect(pages).toHaveLength(3);
    await pages[2].answer();
    expect(times(hook)).toHaveLength(501);
    expect(hook.result.current.historyState).toBe("idle");
    await show(hook, 500, 50);
    expect(pages).toHaveLength(4);
  });

  const reconnect = async (minutesAway: number) => {
    await act(async () => changeAppState("background"));
    await advance(minutesAway * MINUTE);
    for (let i = 1; i <= minutesAway; i++) stored.set(NOW + i * MINUTE, { ...wire(0, 2000 + i), t: NOW + i * MINUTE });
    // The server keeps 5000.
    [...stored.keys()].sort((a, b) => b - a).slice(5000).forEach((t) => stored.delete(t));
    await act(async () => changeAppState("active"));
    await pages[pages.length - 1].answer();
  };

  it("keeps the pages when it reconnects, and fills the time it was away", async () => {
    const hook = await open();
    await show(hook, 500, 50);
    await pages[1].answer();
    await reconnect(600);
    expect(pages[2].req.startTime).toBe(NOW);
    expect(times(hook)).toEqual(Array.from({ length: 1601 }, (_, i) => NOW + (i - 1000) * MINUTE));
    expect(hook.result.current.candles.get().find(({ time }) => time * 1000 === NOW)?.close).toBe(1000);
  });

  it("starts over when it was away for longer than the server remembers", async () => {
    const hook = await open();
    await show(hook, 500, 50);
    await reconnect(6000);
    // The page asked for before belongs to candles that are gone.
    expect(pages[1].signal.aborted).toBe(true);
    await pages[1].answer();
    expect(times(hook)).toEqual(Array.from({ length: 5000 }, (_, i) => NOW + (i + 1001) * MINUTE));
  });
});
