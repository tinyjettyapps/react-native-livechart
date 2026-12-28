import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { CandlePoint, Drawing, LiveChartPoint, SeriesConfig } from "react-native-livechart";
import { TrendLine } from "react-native-livechart/drawings";
import { MovingAverage, Rsi, Volume } from "react-native-livechart/indicators";
import { LiveChartSeries } from "react-native-livechart/series";
import { useSharedValue } from "react-native-reanimated";

import { ChipRow, ControlRow, ToggleChip } from "../../demo-lib/ChipRow";
import { DemoScreen } from "../../demo-lib/DemoScreen";
import { APP_FONT_FAMILY } from "../../demo-lib/fonts";
import { APP_THEME, colors } from "../../demo-lib/theme";

const VIEWS = [
  { value: "averages", label: "Averages" },
  { value: "line", label: "ETH line" },
  { value: "candles", label: "ETH candles" },
  { value: "all", label: "ETH + SOL" },
] as const;
type ViewName = (typeof VIEWS)[number]["value"];
const HINTS: Record<ViewName, string> = {
  averages: "BTC candles in dollars, with the average of the last 7 and the last 25 closes.",
  line: "BTC candles with ETH as a line. Both are measured from the same moment, so their moves compare directly.",
  candles: "Two sets of candles. ETH has its own colors, so the two stay apart where they overlap.",
  all: "Two sets of candles and a line on one axis. Tap a name to hide it.",
};

const CANDLE_SECONDS = 5;
const VISIBLE_CANDLES = 40;
const HISTORY = 120;
const TICK_MS = 250;
const START = { BTC: 97_000, ETH: 3_400, SOL: 180 };
type Asset = keyof typeof START;
type Prices = Record<Asset, CandlePoint[]>;
const NAMES = Object.keys(START) as Asset[];
const COLORS: Record<Asset, string> = { BTC: "#22c55e", ETH: "#818cf8", SOL: "#f59e0b" };
const SHOWN: Record<ViewName, Asset[]> = {
  averages: ["BTC"], line: ["BTC", "ETH"], candles: ["BTC", "ETH"], all: NAMES,
};
const CHART_HEIGHT = 300;
const PANEL_HEIGHT = 64;

const wiggle = (noise: number) => Math.exp((Math.random() - 0.5) * noise);

/** `candles` with one more trade, which either moves the last candle or starts one. */
function withTrade(candles: CandlePoint[], time: number, price: number): CandlePoint[] {
  const start = Math.floor(time / CANDLE_SECONDS) * CANDLE_SECONDS;
  const last = candles[candles.length - 1];
  const size = Math.random() * 10;
  if (last?.time !== start) {
    const open = last?.close ?? price;
    const next = {
      time: start, open, high: Math.max(open, price), low: Math.min(open, price), close: price, volume: size,
    };
    return [...candles.slice(-HISTORY), next];
  }
  const high = Math.max(last.high, price);
  const low = Math.min(last.low, price);
  return [...candles.slice(0, -1), { ...last, high, low, close: price, volume: (last.volume ?? 0) + size }];
}

/** One trade in every asset. They share most of a move, as coins do. */
function tick(prices: Prices, time: number): Prices {
  const market = wiggle(0.002);
  const next = { ...prices };
  for (const name of NAMES) {
    const last = next[name][next[name].length - 1]?.close ?? START[name];
    next[name] = withTrade(next[name], time, last * market * wiggle(0.0012));
  }
  return next;
}

function history(): Prices {
  const now = Date.now() / 1000;
  let prices: Prices = { BTC: [], ETH: [], SOL: [] };
  for (let time = now - HISTORY * CANDLE_SECONDS; time <= now; time += TICK_MS / 1000) {
    prices = tick(prices, time);
  }
  return prices;
}

/** Closes sit where the candle bodies do, in the middle of their slot. */
function average(candles: CandlePoint[], count: number): LiveChartPoint[] {
  return candles.slice(count - 1).map(({ time }, i) => ({
    time: time + CANDLE_SECONDS / 2,
    value: candles.slice(i, i + count).reduce((sum, { close }) => sum + close, 0) / count,
  }));
}

/** A fixed `base` keeps 0% in place when the oldest candles are dropped. */
function lineSeries(id: string, color: string, data: LiveChartPoint[], base?: number): SeriesConfig {
  return { id, label: id, color, data, value: data[data.length - 1].value, base, strokeWidth: 2 };
}

function candleSeries(id: Asset, color: string, all: CandlePoint[]): SeriesConfig {
  const liveCandle = all[all.length - 1];
  return {
    id, label: id, color, data: [], value: liveCandle.close, base: START[id],
    candles: all.slice(0, -1), liveCandle, candleWidth: CANDLE_SECONDS,
  };
}

function buildSeries(view: ViewName, prices: Prices): SeriesConfig[] {
  const { BTC, ETH, SOL } = prices;
  const btc = candleSeries("BTC", COLORS.BTC, BTC);
  const ethCandles = { ...candleSeries("ETH", COLORS.ETH, ETH), upColor: COLORS.ETH, downColor: "#c084fc" };
  if (view === "averages") {
    return [
      btc,
      lineSeries("Avg 7", "#f59e0b", average(BTC, 7)),
      lineSeries("Avg 25", "#38bdf8", average(BTC, 25)),
    ];
  }
  if (view === "line") return [btc, lineSeries("ETH", COLORS.ETH, average(ETH, 1), START.ETH)];
  if (view === "candles") return [btc, ethCandles];
  return [btc, ethCandles, lineSeries("SOL", COLORS.SOL, average(SOL, 1), START.SOL)];
}

export default function StackedSeriesScreen() {
  const [view, setView] = useState<ViewName>("averages");
  const [isTrendOn, setTrendOn] = useState(false);
  const [isVolumeOn, setVolumeOn] = useState(false);
  const [isRsiOn, setRsiOn] = useState(false);
  const [isLineOn, setLineOn] = useState(false);
  const [line, setLine] = useState<Drawing>();
  const showLine = (isOn: boolean) => {
    setLineOn(isOn);
    setLine(undefined);
  };
  // The averages are on a price axis and the rest on percentages, so a line can't move along.
  const changeView = (next: ViewName) => {
    setView(next);
    showLine(false);
  };
  const shown = SHOWN[view];
  const panels = (isVolumeOn ? 1 : 0) + (isRsiOn ? shown.length : 0);
  const [initial] = useState(history);
  const series = useSharedValue(buildSeries(view, initial));

  useEffect(() => {
    let prices = initial;
    const show = () => {
      // Legend chips write `visible` into the shared value, so keep it.
      const hidden = series.get().filter(({ visible }) => visible === false).map(({ id }) => id);
      series.set(buildSeries(view, prices).map((item) => ({ ...item, visible: !hidden.includes(item.id) })));
    };
    show();
    const timer = setInterval(() => {
      prices = tick(prices, Date.now() / 1000);
      show();
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [initial, series, view]);

  return (
    <DemoScreen
      title="Stacked series"
      description="Candles and lines drawn on top of each other in one chart."
      docs="guides/stacked-series"
      chartWrapperStyle={{ height: CHART_HEIGHT + panels * PANEL_HEIGHT }}
      chart={
        <View style={styles.chart}>
          <LiveChartSeries
            series={series}
            theme={APP_THEME}
            timeWindow={VISIBLE_CANDLES * CANDLE_SECONDS}
            windowBufferSeconds={CANDLE_SECONDS}
            priceScale={view === "averages" ? "linear" : "percentage"}
            snapKey={view}
            dot={{ radius: 3, pulse: false, valueLabel: false }}
            scrub={{ tooltip: true, seriesTooltip: true }}
            timeScroll
            zoom
          >
            {isTrendOn && shown.map((id) => (
              <MovingAverage key={id} seriesId={id} period={20} type="exponential" color={COLORS[id]} intervals={[4, 4]} />
            ))}
            {isVolumeOn && <Volume seriesId="BTC" height={PANEL_HEIGHT} resizable />}
            {isRsiOn && shown.map((id) => <Rsi key={id} seriesId={id} color={COLORS[id]} height={PANEL_HEIGHT} resizable />)}
            {isLineOn && <TrendLine from={line?.from} to={line?.to} onChange={setLine} color="#f43f5e" />}
          </LiveChartSeries>
        </View>
      }
    >
      <ChipRow label="Over BTC candles" options={VIEWS} value={view} onChange={changeView} />
      <ControlRow label="Indicators">
        <ToggleChip label="EMA 20" value={isTrendOn} onChange={setTrendOn} />
        <ToggleChip label="BTC volume" value={isVolumeOn} onChange={setVolumeOn} />
        <ToggleChip label="RSI" value={isRsiOn} onChange={setRsiOn} />
      </ControlRow>
      <ControlRow label="Drawing">
        <ToggleChip label="Trend line" value={isLineOn} onChange={showLine} />
      </ControlRow>
      <Text style={styles.hint}>
        {isLineOn && !line ? "Drag on the chart to draw a trend line." : HINTS[view]}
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
