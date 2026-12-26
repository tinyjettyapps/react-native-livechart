import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { BollingerBands, LiveChart, Macd, MovingAverage, Rsi, Volume, Vwap } from "react-native-livechart";
import { useAnimatedReaction, type SharedValue } from "react-native-reanimated";
import { runOnJS } from "react-native-worklets";

import { AnimatedTrendTextInput } from "../../demo-lib/AnimatedTrendTextInput";
import { ChipRow, ControlRow, ToggleChip } from "../../demo-lib/ChipRow";
import { DemoScreen } from "../../demo-lib/DemoScreen";
import {
  APP_FONT_FAMILY,
  APP_FONT_FAMILY_MEDIUM,
  APP_FONT_FAMILY_SEMIBOLD,
} from "../../demo-lib/fonts";
import {
  INTERVAL_SECONDS,
  type DayStats,
  type FeedStatus,
  type Interval,
} from "../../demo-lib/hyperliquid";
import { ACCENT } from "../../demo-lib/shared";
import { APP_THEME, colors } from "../../demo-lib/theme";
import { useHyperliquid } from "../../demo-lib/useHyperliquid";

const COINS = ["BTC", "ETH", "SOL", "HYPE"].map((coin) => ({ value: coin, label: coin }));
const VIEWS = [
  { value: "live", label: "Live trades" },
  { value: "1m", label: "1m" },
  { value: "15m", label: "15m" },
  { value: "1h", label: "1h" },
] as const;
type ViewName = (typeof VIEWS)[number]["value"];

const LIVE_WINDOW_SECONDS = 60;
const VISIBLE_CANDLES = 50;
const UP = "#16a34a";
const DOWN = "#dc2626";
const STATUS: Record<FeedStatus, { label: string; color: string }> = {
  connecting: { label: "Connecting", color: "#eab308" },
  live: { label: "Live", color: UP },
  reconnecting: { label: "Reconnecting", color: DOWN },
};

const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 4,
});

function formatPrice(price: number, tickStep?: number) {
  "worklet";
  const size = tickStep ?? Math.abs(price) / 10_000;
  const decimals = size > 0 ? Math.min(6, Math.max(0, Math.ceil(-Math.log10(size)))) : 0;
  const [whole, fraction] = price.toFixed(decimals).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fraction ? `${grouped}.${fraction}` : grouped;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function twoDigits(n: number) {
  "worklet";
  return n < 10 ? `0${n}` : String(n);
}

function formatMinute(time: number) {
  "worklet";
  const date = new Date(time * 1000);
  return `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
}

/** Hourly candles span days, so a bare clock time would be ambiguous. */
function formatDay(time: number) {
  "worklet";
  const date = new Date(time * 1000);
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${twoDigits(date.getHours())}:00`;
}

const FORMAT_TIME = { live: undefined, "1m": formatMinute, "15m": formatMinute, "1h": formatDay };

function formatVolume(volume: number) {
  return volume >= 1e9 ? `$${(volume / 1e9).toFixed(2)}B` : `$${(volume / 1e6).toFixed(1)}M`;
}

/** Re-renders on every trade, so it is kept apart from the chart. */
function PriceHeader({
  value,
  stats,
  status,
}: {
  value: SharedValue<number>;
  stats: SharedValue<DayStats | null>;
  status: FeedStatus;
}) {
  const [day, setDay] = useState<(DayStats & { change: number }) | null>(null);
  useAnimatedReaction(
    () => {
      const next = stats.get();
      const price = value.get();
      if (!next || !(next.previousPrice > 0) || !(price > 0)) return null;
      return { ...next, change: (price / next.previousPrice - 1) * 100 };
    },
    (next) => runOnJS(setDay)(next),
  );

  return (
    <View style={styles.header}>
      <View style={styles.row}>
        <AnimatedTrendTextInput
          sharedValue={value}
          formatter={dollars}
          baseColor={colors.text}
          upColor={UP}
          downColor={DOWN}
          style={styles.price}
        />
        <View style={styles.status}>
          <View style={[styles.dot, { backgroundColor: STATUS[status].color }]} />
          <Text style={styles.detail}>{STATUS[status].label}</Text>
        </View>
      </View>
      <View style={styles.row}>
        <Text style={[styles.change, { color: (day?.change ?? 0) < 0 ? DOWN : UP }]}>
          {day ? `${day.change < 0 ? "" : "+"}${day.change.toFixed(2)}% 24h` : " "}
        </Text>
        <Text style={styles.detail}>
          {day ? `Vol ${formatVolume(day.volume)} · Funding ${(day.funding * 100).toFixed(4)}%/h` : " "}
        </Text>
      </View>
    </View>
  );
}

export default function HyperliquidScreen() {
  const [coin, setCoin] = useState("BTC");
  const [view, setView] = useState<ViewName>("live");
  const [isPercent, setPercent] = useState(false);
  const [isAverageOn, setAverageOn] = useState(false);
  const [isBandsOn, setBandsOn] = useState(false);
  const [isVwapOn, setVwapOn] = useState(false);
  const [isVolumeOn, setVolumeOn] = useState(true);
  const [isRsiOn, setRsiOn] = useState(false);
  const [isMacdOn, setMacdOn] = useState(false);
  const isLive = view === "live";
  const interval: Interval = isLive ? "1m" : view;
  const { ticks, candles, liveCandle, value, stats, status, isLoaded } = useHyperliquid(coin, interval);
  const candleSeconds = INTERVAL_SECONDS[interval];

  return (
    <DemoScreen
      title="Hyperliquid"
      description="Real perpetual futures prices from Hyperliquid's public WebSocket. Hold to read a price, drag to scroll back."
      docs="quickstart"
      chartWrapperStyle={styles.chartWrapper}
      chart={
        <>
          <PriceHeader value={value} stats={stats} status={status} />
          <View style={styles.chart}>
            <LiveChart
              data={ticks}
              value={value}
              mode={isLive ? "line" : "candle"}
              candles={candles}
              liveCandle={liveCandle}
              candleWidth={candleSeconds}
              timeWindow={isLive ? LIVE_WINDOW_SECONDS : VISIBLE_CANDLES * candleSeconds}
              snapKey={`${coin}:${view}:${isLoaded}`}
              loading={!isLoaded}
              theme={APP_THEME}
              accentColor={ACCENT}
              formatValue={formatPrice}
              formatTime={FORMAT_TIME[view]}
              priceScale={isPercent ? "percentage" : "linear"}
              pulse={{ mode: "onUpdate" }}
              line={{ curve: "linear" }}
              timeScroll
              scrub={{ freeCrosshair: !isLive }}
              yAxis={{ scaleGesture: true }}
              resetButton
            >
              {!isLive && isBandsOn && <BollingerBands color="#818cf8" />}
              {!isLive && isAverageOn && <MovingAverage period={20} color="#f59e0b" />}
              {!isLive && isVwapOn && <Vwap color="#ec4899" />}
              {!isLive && isVolumeOn && <Volume height={56} />}
              {!isLive && isRsiOn && <Rsi />}
              {!isLive && isMacdOn && <Macd />}
            </LiveChart>
          </View>
        </>
      }
    >
      <ChipRow label="Market" options={COINS} value={coin} onChange={setCoin} />
      <ChipRow label="View" options={VIEWS} value={view} onChange={setView} />
      {!isLive && (
        <ControlRow label="Indicators">
          <ToggleChip label="Average 20" value={isAverageOn} onChange={setAverageOn} />
          <ToggleChip label="Bollinger" value={isBandsOn} onChange={setBandsOn} />
          <ToggleChip label="VWAP" value={isVwapOn} onChange={setVwapOn} />
          <ToggleChip label="Volume" value={isVolumeOn} onChange={setVolumeOn} />
          <ToggleChip label="RSI" value={isRsiOn} onChange={setRsiOn} />
          <ToggleChip label="MACD" value={isMacdOn} onChange={setMacdOn} />
        </ControlRow>
      )}
      <ControlRow label="Price axis">
        <ToggleChip label="Show percent change" value={isPercent} onChange={setPercent} />
      </ControlRow>
      <Text style={styles.hint}>
        Live trades draws prices as they trade. The other views load 500 candles, then update the last one as
        trades arrive. The feed closes in the background and catches up when you return.
      </Text>
    </DemoScreen>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: 4, gap: 4, marginBottom: 8 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  price: { fontSize: 30, fontFamily: APP_FONT_FAMILY_SEMIBOLD },
  change: { fontSize: 14, fontFamily: APP_FONT_FAMILY_MEDIUM },
  detail: { color: colors.textMuted, fontSize: 12, fontFamily: APP_FONT_FAMILY },
  status: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  chartWrapper: { height: 500 },
  chart: { flex: 1 },
  hint: { color: colors.textMuted, fontSize: 12, lineHeight: 18, fontFamily: APP_FONT_FAMILY, marginVertical: 8 },
});
