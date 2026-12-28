import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  createIndicator,
  ema,
  LiveChart,
  LiveChartSeries,
  type CandlePoint,
  type LiveChartPoint,
  type SeriesConfig,
} from "react-native-livechart";
import { useSharedValue } from "react-native-reanimated";

import { ChipRow, ControlRow, ToggleChip } from "../../demo-lib/ChipRow";
import { DemoScreen } from "../../demo-lib/DemoScreen";
import { APP_FONT_FAMILY } from "../../demo-lib/fonts";
import { ACCENT } from "../../demo-lib/shared";
import { APP_THEME, colors } from "../../demo-lib/theme";

/** The highest price of the last few candles, as a line on the price. */
const Highest = createIndicator({
  params: { period: 10 },
  label: ({ period }) => `High ${period}`,
  lookback: ({ period }) => period - 1,
  value: (prices, i, { period }) => {
    "worklet";
    let high = prices[i].high;
    for (let j = Math.max(0, i - period + 1); j < i; j++) high = Math.max(high, prices[j].high);
    return high;
  },
});

/** A fast average minus a slow one, as bars in a panel of its own. The chart keeps both averages up to date. */
const Trend = createIndicator({
  params: { fast: 9, slow: 21 },
  label: ({ fast, slow }) => `EMA ${fast} - ${slow}`,
  lookback: 0,
  inputs: ({ fast, slow }) => ({ fast: ema(fast), slow: ema(slow) }),
  value: (_prices, i, _params, { fast, slow }) => {
    "worklet";
    const quick = fast[i];
    const calm = slow[i];
    return quick === null || calm === null ? null : quick - calm;
  },
  type: "bars",
  panel: { height: 64 },
});

/** How far the price moved over some candles, in percent. The first ones have nothing to compare with. */
const Change = createIndicator({
  params: { period: 12 },
  label: ({ period }) => `Change ${period}`,
  lookback: ({ period }) => period,
  value: (prices, i, { period }) => {
    "worklet";
    if (i < period) return null;
    return (prices[i].value / prices[i - period].value - 1) * 100;
  },
  panel: { height: 64, guides: [0] },
});

const CHARTS = [
  { value: "one", label: "BTC" },
  { value: "both", label: "BTC and ETH, in percent" },
] as const;
const PERIODS = [
  { value: 10, label: "10" },
  { value: 20, label: "20" },
  { value: 50, label: "50" },
] as const;
const COINS = [
  { value: "BTC", label: "BTC" },
  { value: "ETH", label: "ETH" },
] as const;
const COLORS = { highest: "#14b8a6", change: "#f59e0b", BTC: "#22c55e", ETH: "#818cf8" };

const START = { BTC: 97_000, ETH: 3_400 };
type Coin = keyof typeof START;
type Prices = Record<Coin, CandlePoint[]>;
const CANDLE_SECONDS = 5;
const VISIBLE_CANDLES = 45;
const HISTORY = 150;
const TICK_MS = 250;
const CHART_HEIGHT = 300;
const PANEL_HEIGHT = 64;

const wiggle = (noise: number) => Math.exp((Math.random() - 0.5) * noise);

/** `candles` with one more trade, which either moves the last candle or starts one. */
function withTrade(candles: CandlePoint[], time: number, price: number): CandlePoint[] {
  const start = Math.floor(time / CANDLE_SECONDS) * CANDLE_SECONDS;
  const last = candles[candles.length - 1];
  if (last?.time !== start) {
    const open = last?.close ?? price;
    const next = { time: start, open, high: Math.max(open, price), low: Math.min(open, price), close: price };
    return [...candles.slice(-HISTORY), next];
  }
  const { high, low } = last;
  return [...candles.slice(0, -1), { ...last, high: Math.max(high, price), low: Math.min(low, price), close: price }];
}

/** One trade in both coins, which share most of a move. */
function tick({ BTC, ETH }: Prices, time: number): Prices {
  const market = wiggle(0.003);
  const last = (candles: CandlePoint[], start: number) => candles[candles.length - 1]?.close ?? start;
  return {
    BTC: withTrade(BTC, time, last(BTC, START.BTC) * market * wiggle(0.001)),
    ETH: withTrade(ETH, time, last(ETH, START.ETH) * market * wiggle(0.002)),
  };
}

function history(): Prices {
  const now = Date.now() / 1000;
  let prices: Prices = { BTC: [], ETH: [] };
  for (let time = now - HISTORY * CANDLE_SECONDS; time <= now; time += TICK_MS / 1000) prices = tick(prices, time);
  return prices;
}

/** Closes in the middle of their candles. */
const closes = (candles: CandlePoint[]): LiveChartPoint[] =>
  candles.map(({ time, close }) => ({ time: time + CANDLE_SECONDS / 2, value: close }));

/** BTC as candles and ETH as a line. A fixed `base` keeps 0% in place when the oldest candles are dropped. */
function bothCoins({ BTC, ETH }: Prices): SeriesConfig[] {
  const liveCandle = BTC[BTC.length - 1];
  return [
    {
      id: "BTC", label: "BTC", color: COLORS.BTC, data: [], value: liveCandle.close, base: START.BTC,
      candles: BTC.slice(0, -1), liveCandle, candleWidth: CANDLE_SECONDS,
    },
    {
      id: "ETH", label: "ETH", color: COLORS.ETH, data: closes(ETH), value: ETH[ETH.length - 1].close,
      base: START.ETH, strokeWidth: 2,
    },
  ];
}

export default function CustomIndicatorsScreen() {
  const [chart, setChart] = useState<"one" | "both">("one");
  const [coin, setCoin] = useState<Coin>("BTC");
  const [isHighestOn, setHighestOn] = useState(true);
  const [period, setPeriod] = useState(10);
  const [isTrendOn, setTrendOn] = useState(true);
  const [isChangeOn, setChangeOn] = useState(false);

  const [initial] = useState(history);
  const live = initial.BTC[initial.BTC.length - 1];
  const candles = useSharedValue(initial.BTC.slice(0, -1));
  const liveCandle = useSharedValue<CandlePoint | null>(live);
  const data = useSharedValue(closes(initial.BTC));
  const value = useSharedValue(live.close);
  const series = useSharedValue(bothCoins(initial));

  useEffect(() => {
    let prices = initial;
    const timer = setInterval(() => {
      prices = tick(prices, Date.now() / 1000);
      const { BTC } = prices;
      const last = BTC[BTC.length - 1];
      if (last.time !== liveCandle.get()?.time) candles.set(BTC.slice(0, -1));
      liveCandle.set(last);
      data.set(closes(BTC));
      value.set(last.close);
      // Legend chips write `visible` into the shared value, so keep it.
      const shown = series.get().map(({ visible }) => visible);
      series.set(bothCoins(prices).map((item, i) => ({ ...item, visible: shown[i] })));
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [initial, candles, liveCandle, data, value, series]);

  // The same components work in either chart. `LiveChart` has one series and ignores the id.
  const indicators = (
    <>
      {isHighestOn && <Highest seriesId={coin} period={period} color={COLORS.highest} intervals={[4, 4]} />}
      {isTrendOn && <Trend seriesId={coin} resizable />}
      {isChangeOn && <Change seriesId={coin} color={COLORS.change} resizable />}
    </>
  );
  const panels = (isTrendOn ? 1 : 0) + (isChangeOn ? 1 : 0);

  return (
    <DemoScreen
      title="Custom indicators"
      description="Three indicators made with createIndicator: a line on the price, bars and a line in panels. Hold to read them all."
      docs="guides/custom-indicators"
      chartWrapperStyle={{ height: CHART_HEIGHT + panels * PANEL_HEIGHT }}
      chart={
        <View style={styles.chart}>
          {chart === "one" ? (
            <LiveChart
              data={data}
              value={value}
              mode="candle"
              candles={candles}
              liveCandle={liveCandle}
              candleWidth={CANDLE_SECONDS}
              timeWindow={VISIBLE_CANDLES * CANDLE_SECONDS}
              theme={APP_THEME}
              accentColor={ACCENT}
              gradient={false}
              timeScroll
              zoom
            >
              {indicators}
            </LiveChart>
          ) : (
            <LiveChartSeries
              series={series}
              timeWindow={VISIBLE_CANDLES * CANDLE_SECONDS}
              windowBufferSeconds={CANDLE_SECONDS}
              priceScale="percentage"
              theme={APP_THEME}
              dot={{ radius: 3, pulse: false, valueLabel: false }}
              scrub={{ tooltip: true, seriesTooltip: true }}
              timeScroll
              zoom
            >
              {indicators}
            </LiveChartSeries>
          )}
        </View>
      }
    >
      <ChipRow label="Chart" options={CHARTS} value={chart} onChange={setChart} />
      {chart === "both" && <ChipRow label="Indicators read" options={COINS} value={coin} onChange={setCoin} />}
      <ControlRow label="Indicators">
        <ToggleChip label="Highest" value={isHighestOn} onChange={setHighestOn} />
        <ToggleChip label="EMA 9 - 21" value={isTrendOn} onChange={setTrendOn} />
        <ToggleChip label="Change 12" value={isChangeOn} onChange={setChangeOn} />
      </ControlRow>
      {isHighestOn && <ChipRow label="Highest of the last" options={PERIODS} value={period} onChange={setPeriod} />}
      <Text style={styles.hint}>
        {isChangeOn
          ? "Change 12 needs 12 candles before its own, so it starts a little after the price. Scroll back to see it."
          : "Each is a formula for one value. A new price works out that one, however long the history is."}
      </Text>
    </DemoScreen>
  );
}

const styles = StyleSheet.create({
  chart: { flex: 1 },
  hint: {
    color: colors.textMuted,
    fontSize: 12,
    lineHeight: 18,
    fontFamily: APP_FONT_FAMILY,
    marginVertical: 8,
  },
});
