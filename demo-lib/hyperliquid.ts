import type { CandlePoint, LiveChartPoint } from "react-native-livechart";

/**
 * Public Hyperliquid market data: history over HTTP, then trades, candles and
 * 24h stats over one WebSocket. No API key needed.
 * https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket
 */
const WS_URL = "wss://api.hyperliquid.xyz/ws";
const INFO_URL = "https://api.hyperliquid.xyz/info";

export type Interval = "1m" | "15m" | "1h";
export const INTERVAL_SECONDS: Record<Interval, number> = { "1m": 60, "15m": 900, "1h": 3600 };

const HISTORY_CANDLES = 500;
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

/** Replace the candle with the same start time, or append a newer one. */
export function upsertCandle(candles: CandlePoint[], candle: CandlePoint): CandlePoint[] {
  const last = candles[candles.length - 1];
  if (!last || candle.time > last.time) return [...candles, candle];
  return candles.map((item) => (item.time === candle.time ? candle : item));
}

/** Append only the points newer than the last one. */
export function appendNewer(points: LiveChartPoint[], next: LiveChartPoint[]): LiveChartPoint[] {
  let last = points.length > 0 ? points[points.length - 1].time : -Infinity;
  const newer = next.filter((point) => {
    const isNewer = point.time > last;
    if (isNewer) last = point.time;
    return isNewer;
  });
  return newer.length > 0 ? [...points, ...newer] : points;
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

    const endTime = Date.now();
    const startTime = endTime - HISTORY_CANDLES * INTERVAL_SECONDS[interval] * 1000;
    fetch(INFO_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "candleSnapshot", req: { coin, interval, startTime, endTime } }),
      signal: request.signal,
    })
      .then((response) => {
        if (!response.ok) throw new Error(`Hyperliquid answered ${response.status}`);
        return response.json() as Promise<WireCandle[]>;
      })
      .then((candles) => {
        if (!isActive) return;
        handlers.onHistory(candles.map(toCandle));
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
