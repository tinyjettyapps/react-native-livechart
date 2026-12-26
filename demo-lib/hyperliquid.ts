import type { CandlePoint, LiveChartPoint, VisibleRange } from "react-native-livechart";

/**
 * Public Hyperliquid market data: history over HTTP, then trades, candles and
 * 24h stats over one WebSocket. No API key needed.
 * https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket
 */
const WS_URL = "wss://api.hyperliquid.xyz/ws";
const INFO_URL = "https://api.hyperliquid.xyz/info";

export type Interval = "1m" | "5m" | "15m" | "1h" | "4h" | "1d";
export const INTERVAL_SECONDS: Record<Interval, number> = {
  "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "4h": 14_400, "1d": 86_400,
};

/** Candles in the first request and in each older page. */
const PAGE_CANDLES = 500;
/** The server has the newest 5000 of each interval, and sends them in one answer if asked. */
const MAX_CANDLES = 5000;
const REQUEST_TIMEOUT_MS = 15_000;
/** The server closes a connection that was silent for 60 seconds. */
const PING_MS = 15_000;
/** A dropped mobile connection often never reports a close. */
const SILENCE_MS = 45_000;
const MAX_RETRY_MS = 15_000;

export type FeedStatus = "connecting" | "live" | "reconnecting";
export type DayStats = { previousPrice: number; volume: number; funding: number };

/** Prices and sizes arrive as strings, times in milliseconds. */
type WireCandle = { t: number; s: string; i: string; o: string; h: string; l: string; c: string; v: string };
type WireTrade = { coin: string; px: string; time: number };
type WireStats = { coin: string; ctx: { prevDayPx: string; dayNtlVlm: string; funding: string } };
type Message =
  | { channel: "candle"; data: WireCandle }
  | { channel: "trades"; data: WireTrade[] }
  | { channel: "activeAssetCtx"; data: WireStats }
  | { channel: "subscriptionResponse" | "pong" | "error" };

export type FeedHandlers = {
  onStatus: (status: FeedStatus) => void;
  /** Start of the newest candle so far, in seconds. History goes on from there. */
  getNewest: () => number | null;
  /** After every (re)connect. The last candle is the one still forming. */
  onHistory: (candles: CandlePoint[]) => void;
  onCandle: (candle: CandlePoint) => void;
  onTrades: (trades: LiveChartPoint[]) => void;
  onStats: (stats: DayStats) => void;
};

function toCandle(wire: WireCandle): CandlePoint {
  return {
    time: wire.t / 1000,
    open: Number(wire.o),
    high: Number(wire.h),
    low: Number(wire.l),
    close: Number(wire.c),
    volume: Number(wire.v),
  };
}

/** Candles from one time (seconds) to another, both included, oldest first. */
async function fetchCandles(
  coin: string,
  interval: Interval,
  from: number,
  to: number,
  request: AbortController,
): Promise<CandlePoint[]> {
  // `fetch` itself waits forever, and nothing else loads until it is done.
  const timeout = setTimeout(() => request.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(INFO_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "candleSnapshot",
        req: { coin, interval, startTime: Math.round(from * 1000), endTime: Math.round(to * 1000) },
      }),
      signal: request.signal,
    });
    if (!response.ok) throw new Error(`Hyperliquid answered ${response.status}`);
    return ((await response.json()) as WireCandle[]).map(toCandle);
  } finally {
    clearTimeout(timeout);
  }
}

export type HistoryState = "idle" | "loading" | "failed" | "start";

const widthOf = ({ startSec, endSec }: VisibleRange) => endSec - startSec;

/** Whether the user scrolled or zoomed. Following live moves the range by itself. */
function hasMoved(from: VisibleRange, to: VisibleRange): boolean {
  if (from.following !== to.following) return true;
  if (Math.abs(widthOf(to) - widthOf(from)) > widthOf(from) / 1000) return true;
  return !to.following && to.startSec !== from.startSec;
}

/**
 * Loads older candles, one page at a time, while the chart is within a window of the
 * oldest one it has. A failed page is asked for again on the next scroll, not before.
 */
export function createHistoryPager(
  coin: string,
  interval: Interval,
  { getOldest, onPage, onState }: {
    /** Start of the oldest candle, in seconds. `null` before there is any. */
    getOldest: () => number | null;
    /** Older candles that end where the others start. */
    onPage: (candles: CandlePoint[]) => void;
    onState: (state: HistoryState) => void;
  },
) {
  let range: VisibleRange | null = null;
  let request: AbortController | null = null;
  let failedAt: VisibleRange | null = null;
  let isAtStart = false;

  const update = () => {
    const oldest = getOldest();
    if (oldest === null || !range) return;
    const isNear = range.startSec <= oldest + widthOf(range);
    if (isNear && !request && !isAtStart && (!failedAt || hasMoved(failedAt, range))) load(oldest, range);
    onState(request ? "loading" : !isNear ? "idle" : isAtStart ? "start" : failedAt ? "failed" : "idle");
  };

  const load = (oldest: number, { startSec, endSec }: VisibleRange) => {
    const seconds = INTERVAL_SECONDS[interval];
    // Two windows further than the chart shows, however far it is zoomed out.
    const wanted = (oldest - Math.min(startSec, oldest) + 2 * (endSec - startSec)) / seconds;
    const count = Math.min(Math.max(PAGE_CANDLES, Math.ceil(wanted)), MAX_CANDLES);
    const current = new AbortController();
    request = current;
    failedAt = null;
    // Both ends are included, so the last one is just before the oldest candle.
    fetchCandles(coin, interval, oldest - count * seconds, oldest - 0.001, current)
      .then((candles) => {
        if (request !== current) return;
        if (candles.length > 0) onPage(candles);
        else isAtStart = true;
      })
      .catch(() => {
        if (request === current) failedAt = range;
      })
      .finally(() => {
        if (request !== current) return;
        request = null;
        // The chart may have moved on, or the page was short.
        update();
      });
  };

  const stop = () => {
    request?.abort();
    request = null;
  };
  return {
    setRange(next: VisibleRange) {
      // Before there is history the chart still shows the range of the last market.
      if (getOldest() !== null) range = next;
      update();
    },
    /** For when all candles were replaced. */
    restart() {
      stop();
      failedAt = null;
      isAtStart = false;
      update();
    },
    stop,
  };
}

/** The points newer than the last one before them. */
export function newerPoints(last: number, points: LiveChartPoint[]): LiveChartPoint[] {
  return points.filter((point) => {
    const isNewer = point.time > last;
    if (isNewer) last = point.time;
    return isNewer;
  });
}

/** Stream one coin until the returned function is called. Reconnects by itself. */
export function openHyperliquidFeed(
  coin: string,
  interval: Interval,
  handlers: FeedHandlers,
): () => void {
  let isClosed = false;
  let attempt = 0;
  let stopConnection = () => {};
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  const connect = () => {
    const socket = new WebSocket(WS_URL);
    const request = new AbortController();
    let isActive = true;
    let lastMessageAt = Date.now();
    // Messages that arrive before the history they continue.
    let queue: Message[] | null = [];

    const stop = () => {
      isActive = false;
      clearInterval(heartbeat);
      request.abort();
      socket.close();
    };
    const retry = () => {
      if (!isActive) return;
      stop();
      handlers.onStatus("reconnecting");
      retryTimer = setTimeout(connect, Math.min(1000 * 2 ** attempt, MAX_RETRY_MS));
      attempt += 1;
    };
    const heartbeat = setInterval(() => {
      if (Date.now() - lastMessageAt > SILENCE_MS) retry();
      else if (socket.readyState === WebSocket.OPEN) socket.send('{"method":"ping"}');
    }, PING_MS);
    stopConnection = stop;

    const handle = (message: Message) => {
      if (message.channel === "candle") {
        if (message.data.s === coin && message.data.i === interval) handlers.onCandle(toCandle(message.data));
      } else if (message.channel === "trades") {
        const trades = message.data.filter((trade) => trade.coin === coin);
        handlers.onTrades(trades.map((trade) => ({ time: trade.time / 1000, value: Number(trade.px) })));
      } else if (message.channel === "activeAssetCtx" && message.data.coin === coin) {
        const { prevDayPx, dayNtlVlm, funding } = message.data.ctx;
        handlers.onStats({
          previousPrice: Number(prevDayPx),
          volume: Number(dayNtlVlm),
          funding: Number(funding),
        });
      }
    };

    socket.onopen = () => {
      for (const subscription of [
        { type: "candle", coin, interval },
        { type: "trades", coin },
        { type: "activeAssetCtx", coin },
      ]) {
        socket.send(JSON.stringify({ method: "subscribe", subscription }));
      }
    };
    socket.onmessage = (event) => {
      if (!isActive) return;
      lastMessageAt = Date.now();
      const message = JSON.parse(String(event.data)) as Message;
      if (queue) queue.push(message);
      else handle(message);
    };
    socket.onerror = retry;
    socket.onclose = retry;

    // Everything since the last candle, so that a long break leaves no hole.
    const now = Date.now() / 1000;
    const from = handlers.getNewest() ?? now - PAGE_CANDLES * INTERVAL_SECONDS[interval];
    fetchCandles(coin, interval, from, now, request)
      .then((candles) => {
        if (!isActive) return;
        handlers.onHistory(candles);
        const waiting = queue ?? [];
        queue = null;
        waiting.forEach(handle);
        attempt = 0;
        handlers.onStatus("live");
      })
      .catch(retry);
  };

  handlers.onStatus("connecting");
  connect();
  return () => {
    if (isClosed) return;
    isClosed = true;
    clearTimeout(retryTimer);
    stopConnection();
  };
}
