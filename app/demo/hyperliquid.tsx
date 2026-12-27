import * as Haptics from "expo-haptics";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  BollingerBands,
  FibonacciLevels,
  HorizontalLine,
  IndicatorBars,
  IndicatorPanel,
  Indicator,
  LiveChart,
  Macd,
  MovingAverage,
  Rsi,
  TrendLine,
  Volume,
  Vwap,
  type CandlePoint,
  type LiveChartHandle,
  type PriceCrossEvent,
  type ReferenceLine,
  type VisibleRange,
} from "react-native-livechart";
import { useAnimatedReaction, type SharedValue } from "react-native-reanimated";
import { runOnJS } from "react-native-worklets";

import { AnimatedTrendTextInput } from "../../demo-lib/AnimatedTrendTextInput";
import { Chip, ChipRow, ControlRow, ToggleChip } from "../../demo-lib/ChipRow";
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
  type HistoryState,
  type Interval,
} from "../../demo-lib/hyperliquid";
import {
  newMarkId,
  useHyperliquidMarks,
  type Mark,
  type MarkPlace,
  type MarkTool,
} from "../../demo-lib/hyperliquidMarks";
import { ACCENT } from "../../demo-lib/shared";
import { APP_THEME, colors } from "../../demo-lib/theme";
import { useHyperliquid } from "../../demo-lib/useHyperliquid";

const COINS = ["BTC", "ETH", "SOL", "HYPE"].map((coin) => ({ value: coin, label: coin }));
type ChartType = "candles" | "line" | "trades";
const CHARTS: { value: ChartType; label: string }[] = [
  { value: "candles", label: "Candles" },
  { value: "line", label: "Line" },
  { value: "trades", label: "Live trades" },
];
const INTERVALS = Object.keys(INTERVAL_SECONDS) as Interval[];

const LIVE_WINDOW_SECONDS = 60;
/** A week of 4h. */
const VISIBLE_CANDLES = 42;
/** Height of the price plot with its time axis. Panels come on top of it. */
const PLOT_HEIGHT = 340;
const VOLUME_HEIGHT = 56;
const PANEL_HEIGHT = 80;
const UP = "#16a34a";
const DOWN = "#dc2626";
const VWAP_COLOR = "#ec4899";
const TOOLS: Record<MarkTool, { label: string; name: string; color: string; hint: string }> = {
  trend: { label: "Trend line", name: "trend line", color: "#0d9488", hint: "Drag on the chart to draw the line" },
  level: { label: "Level", name: "level", color: "#0284c7", hint: "Press the chart and drag to the price" },
  fibonacci: { label: "Fibonacci", name: "Fibonacci", color: "#7c3aed", hint: "Drag from the start of the move to its end" },
  alert: { label: "Alert", name: "alert", color: "#d97706", hint: "Drag the Alert tag to your price" },
};
const DRAWN_TOOLS = ["trend", "level", "fibonacci"] as const;
/** Across the tag, in px. A drag that starts anywhere else on an alert's line scrolls the chart. */
const ALERT_TAG: [number, number] = [0, 80];
const CROSSING_SHOWN_MS = 8000;
const STATUS: Record<FeedStatus, { label: string; color: string }> = {
  connecting: { label: "Connecting", color: "#eab308" },
  live: { label: "Live", color: UP },
  reconnecting: { label: "Reconnecting", color: DOWN },
};
const HISTORY: Record<HistoryState, string> = {
  idle: "",
  loading: "Loading older candles…",
  failed: "Could not load older candles. Scroll to try again.",
  start: "Start of history",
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

/** Hyperliquid's prices have five digits, or more in front of the point. */
const decimalsOf = (price: number) => Math.max(0, 4 - Math.floor(Math.log10(price)));
const roundPrice = (price: number) => Number(price.toFixed(decimalsOf(price)));

/** A free price above the current one, about a candle or two away. */
function newAlertPrice(price: number, candleSeconds: number, alerts: Mark[]) {
  const step = price * 0.0005 * Math.sqrt(candleSeconds / 60);
  let at = price + step;
  while (alerts.some((alert) => Math.abs(alert.price! - at) < step / 2)) at += step;
  return roundPrice(at);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const THIS_YEAR = new Date().getFullYear();

function twoDigits(n: number) {
  "worklet";
  return n < 10 ? `0${n}` : String(n);
}

function clock(date: Date) {
  "worklet";
  return `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
}

function day(date: Date) {
  "worklet";
  return `${date.getDate()} ${MONTHS[date.getMonth()]}`;
}

// The time axis. All times are in the phone's own time zone.
function formatSecond(time: number) {
  "worklet";
  const date = new Date(time * 1000);
  return `${clock(date)}:${twoDigits(date.getSeconds())}`;
}

/** The time, with the date on the first label of a day. */
function firstOfDay(time: number, hours: number) {
  "worklet";
  const date = new Date(time * 1000);
  if (date.getHours() >= hours) return clock(date);
  // Labels are on whole hours of UTC, so not everywhere at midnight.
  return date.getHours() + date.getMinutes() === 0 ? day(date) : `${day(date)} ${clock(date)}`;
}

function formatMinute(time: number) {
  "worklet";
  // 00:10 and 00:30 have a label before them, unless only whole hours of UTC do.
  const date = new Date(time * 1000);
  return date.getMinutes() === 0 || time % 3600 === 0 ? firstOfDay(time, 1) : clock(date);
}

const hoursApart = (hours: number) => (time: number) => {
  "worklet";
  return firstOfDay(time, hours);
};

function formatDayHour(time: number) {
  "worklet";
  const date = new Date(time * 1000);
  return `${day(date)} ${clock(date)}`;
}

function formatDay(time: number) {
  "worklet";
  const date = new Date(time * 1000);
  const year = date.getFullYear();
  return year === THIS_YEAR ? day(date) : `${day(date)} ${year}`;
}

const FORMAT_AXIS = {
  minutes: formatMinute, hours2: hoursApart(2), hours4: hoursApart(4), hours8: hoursApart(8),
  dayHours: formatDayHour, days: formatDay,
};

/** By how far apart the labels are on a phone. */
function axisLabelsFor(windowSeconds: number): keyof typeof FORMAT_AXIS {
  const hours = windowSeconds / 3600;
  if (hours <= 4) return "minutes";
  if (hours <= 8) return "hours2";
  if (hours <= 16) return "hours4";
  if (hours <= 24) return "hours8";
  return hours <= 72 ? "dayHours" : "days";
}

// Under the finger.
function formatFull(time: number) {
  "worklet";
  const date = new Date(time * 1000);
  return `${day(date)} ${date.getFullYear()} ${clock(date)}`;
}

function formatFullSecond(time: number) {
  "worklet";
  const date = new Date(time * 1000);
  return `${day(date)} ${date.getFullYear()} ${formatSecond(time)}`;
}

function formatVolume(volume: number) {
  "worklet";
  return volume >= 1e9 ? `$${(volume / 1e9).toFixed(2)}B` : `$${(volume / 1e6).toFixed(1)}M`;
}

// A line chart hands its indicators prices only, so these two read the candles behind it.
function volumes(candles: CandlePoint[]) {
  "worklet";
  return candles.map(({ volume }) => volume ?? 0);
}

/** Average price paid since midnight UTC, weighted by volume. */
function averagePaid(candles: CandlePoint[]) {
  "worklet";
  let today = NaN;
  let paid = 0;
  let traded = 0;
  return candles.map(({ time, high, low, close, volume = 0 }) => {
    const date = Math.floor(time / 86_400);
    if (date !== today) {
      today = date;
      paid = 0;
      traded = 0;
    }
    paid += ((high + low + close) / 3) * volume;
    traded += volume;
    return traded > 0 ? paid / traded : null;
  });
}

interface Crossing extends PriceCrossEvent {
  /** Of the alert. */
  id: string;
  coin: string;
}

/** Renders again on every trade, so it is kept apart from the chart. */
function PriceHeader({
  value,
  stats,
  status,
  crossings,
  onRead,
}: {
  value: SharedValue<number>;
  stats: SharedValue<DayStats | null>;
  status: FeedStatus;
  crossings: Crossing[];
  onRead: () => void;
}) {
  const [texts, setTexts] = useState(["", " "]);
  useAnimatedReaction(
    () => {
      const today = stats.get();
      const price = value.get();
      if (!today || !(today.previousPrice > 0) || !(price > 0)) return "\n ";
      const change = (price / today.previousPrice - 1) * 100;
      return `${change < 0 ? "" : "+"}${change.toFixed(2)}% 24h\nVol ${formatVolume(today.volume)} · Funding ${(today.funding * 100).toFixed(4)}%/h`;
    },
    (next, last) => {
      if (next !== last) runOnJS(setTexts)(next.split("\n"));
    },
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
      {crossings.length === 0 ? (
        <View style={styles.row}>
          <Text style={[styles.change, { color: texts[0].startsWith("-") ? DOWN : UP }]}>{texts[0]}</Text>
          <Text style={styles.detail}>{texts[1]}</Text>
        </View>
      ) : (
        crossings.map(({ id, coin, direction, value: at, price }) => (
          <Pressable key={id} accessibilityRole="alert" onPress={onRead} style={styles.crossing}>
            <Text style={styles.crossingText}>
              {`${coin} ${direction === "up" ? "rose above" : "fell below"} ${formatPrice(at)}, now ${formatPrice(price)}`}
            </Text>
          </Pressable>
        ))
      )}
    </View>
  );
}

export default function HyperliquidScreen() {
  const [coin, setCoin] = useState("BTC");
  const [chart, setChart] = useState<ChartType>("candles");
  const [pickedInterval, setPickedInterval] = useState<Interval>("1m");
  const [isPercent, setPercent] = useState(false);
  const [isAverageOn, setAverageOn] = useState(false);
  const [isBandsOn, setBandsOn] = useState(false);
  const [isVwapOn, setVwapOn] = useState(false);
  const [isVolumeOn, setVolumeOn] = useState(true);
  const [isRsiOn, setRsiOn] = useState(false);
  const [isMacdOn, setMacdOn] = useState(false);

  const isTrades = chart === "trades";
  const isCandles = chart === "candles";
  const interval = isTrades ? "1m" : pickedInterval;
  const candleSeconds = INTERVAL_SECONDS[interval];
  const timeWindow = isTrades ? LIVE_WINDOW_SECONDS : VISIBLE_CANDLES * candleSeconds;
  const {
    candles, liveCandle, closes, ticks, value, stats, status, historyState, handleVisibleRange, isLoaded, isPriced,
  } = useHyperliquid(coin, interval);

  const [marks, setMarks] = useHyperliquidMarks(coin);
  /** Drawn by the next drag on the chart. */
  const [waiting, setWaiting] = useState<Mark | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hint, setHint] = useState("");
  const [crossings, setCrossings] = useState<Crossing[]>([]);
  useEffect(() => {
    if (crossings.length === 0) return;
    const timer = setTimeout(() => setCrossings([]), CROSSING_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [crossings]);

  const alerts = marks.filter(({ tool }) => tool === "alert");
  const selected = marks.find(({ id }) => id === selectedId);
  const putAway = () => {
    setWaiting(null);
    setSelectedId(null);
    setHint("");
  };
  const pickTool = (tool: MarkTool) => {
    putAway();
    if (waiting?.tool === tool) return;
    setWaiting({ id: newMarkId(), tool });
    setHint(TOOLS[tool].hint);
  };
  const finish = (mark: Mark, ends: MarkPlace) => {
    setMarks((all) => [...all, { ...mark, ...ends }]);
    putAway();
    setSelectedId(mark.id);
  };
  const move = (id: string, place: MarkPlace) =>
    setMarks((all) => all.map((mark) => (mark.id === id ? { ...mark, ...place } : mark)));
  const addAlert = () => {
    putAway();
    const price = newAlertPrice(value.get(), candleSeconds, alerts);
    setMarks((all) => [...all, { id: newMarkId(), tool: "alert", price }]);
    setHint(TOOLS.alert.hint);
  };
  const deleteSelected = () => {
    setMarks((all) => all.filter(({ id }) => id !== selectedId));
    putAway();
  };
  const tellCrossing = (id: string, event: PriceCrossEvent) => {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    setCrossings((all) => [{ ...event, id, coin }, ...all.filter((crossing) => crossing.id !== id)]);
  };
  // None before the coin has a price: the jump to its first one would cross them.
  const alertLines = (isPriced ? alerts : []).map(
    ({ id, price }): ReferenceLine => ({
      id,
      value: price,
      label: TOOLS.alert.label,
      color: TOOLS.alert.color,
      strokeWidth: id === selectedId ? 2 : 1,
      badge: id === selectedId ? { icon: "●", background: TOOLS.alert.color, textColor: "#ffffff" } : { icon: "●" },
      valueBadge: { position: "axis" },
      excludeFromRange: true,
      draggable: true,
      grabRange: ALERT_TAG,
      snap: 10 ** -decimalsOf(price!),
      onCommit: (at) => {
        move(id, { price: roundPrice(at) });
        setHint("");
      },
      onCross: (event) => tellCrossing(id, event),
    }),
  );

  const chartRef = useRef<LiveChartHandle>(null);
  const [axisLabels, setAxisLabels] = useState(axisLabelsFor(timeWindow));
  const handleRange = useCallback(
    (range: VisibleRange) => {
      handleVisibleRange(range);
      setAxisLabels(axisLabelsFor(range.endSec - range.startSec));
    },
    [handleVisibleRange],
  );
  // Another market or time scale starts at the latest price. Candles, line and indicators
  // stay where the chart is.
  const pickCoin = (next: string) => {
    setCoin(next);
    putAway();
    chartRef.current?.resetView();
  };
  const pickInterval = (next: Interval) => {
    setPickedInterval(next);
    chartRef.current?.resetView();
  };
  const pickChart = (next: ChartType) => {
    if (isTrades !== (next === "trades")) chartRef.current?.resetView();
    setChart(next);
  };

  const lineVolume = useCallback(() => {
    "worklet";
    return volumes(candles.get());
  }, [candles]);
  const lineVwap = useCallback(() => {
    "worklet";
    return averagePaid(candles.get());
  }, [candles]);
  const panelsHeight = isTrades
    ? 0
    : (isVolumeOn ? VOLUME_HEIGHT : 0) + (isRsiOn ? PANEL_HEIGHT : 0) + (isMacdOn ? PANEL_HEIGHT : 0);

  return (
    <DemoScreen
      title="Hyperliquid"
      description="Real futures prices. Drag to scroll back, pinch to zoom, hold to read a candle."
      docs="guides/loading-data-on-scroll"
      pinned={
        <PriceHeader
          value={value}
          stats={stats}
          status={status}
          crossings={crossings}
          onRead={() => setCrossings([])}
        />
      }
      chart={
        <>
          <ChipRow options={CHARTS} value={chart} onChange={pickChart} />
          <ControlRow>
            {INTERVALS.map((name) => (
              <Chip
                key={name}
                label={name}
                active={!isTrades && name === pickedInterval}
                disabled={isTrades}
                onPress={() => pickInterval(name)}
              />
            ))}
          </ControlRow>
          <View>
            <LiveChart
              ref={chartRef}
              data={isTrades ? ticks : closes}
              value={value}
              mode={isCandles ? "candle" : "line"}
              candles={candles}
              liveCandle={liveCandle}
              candleWidth={candleSeconds}
              timeWindow={timeWindow}
              snapKey={`${coin}:${interval}:${isTrades}:${isLoaded}`}
              loading={!isLoaded}
              minHeight={PLOT_HEIGHT + panelsHeight}
              theme={APP_THEME}
              accentColor={ACCENT}
              formatValue={formatPrice}
              formatTime={isTrades ? formatSecond : FORMAT_AXIS[axisLabels]}
              priceScale={isPercent ? "percentage" : "linear"}
              line={{ curve: "linear" }}
              timeScroll
              zoom
              scrub={{ formatTime: isTrades ? formatFullSecond : formatFull }}
              yAxis={{ scaleGesture: true }}
              resetButton
              onVisibleRangeChange={handleRange}
              // The range comes once a second, and at once for this one. So a fast scroll loads in time.
              onReachStart={noop}
              referenceLines={alertLines}
              onReferenceLinePress={({ id }) => {
                putAway();
                setSelectedId(id ?? null);
              }}
            >
              {!isTrades && isBandsOn && <BollingerBands color="#818cf8" />}
              {!isTrades && isAverageOn && <MovingAverage period={20} color="#f59e0b" />}
              {isCandles && isVwapOn && <Vwap color={VWAP_COLOR} />}
              {chart === "line" && isVwapOn && <Indicator label="VWAP" compute={lineVwap} color={VWAP_COLOR} />}
              {/* The key puts the panels in this order again when volume changes its kind. */}
              {!isTrades && (
                <Fragment key={chart}>
                  {isVolumeOn &&
                    (isCandles ? (
                      <Volume height={VOLUME_HEIGHT} />
                    ) : (
                      <IndicatorPanel label="Vol" height={VOLUME_HEIGHT}>
                        <IndicatorBars label="Vol" compute={lineVolume} upColor={colors.textFaint} opacity={0.6} />
                      </IndicatorPanel>
                    ))}
                  {isRsiOn && <Rsi height={PANEL_HEIGHT} />}
                  {isMacdOn && <Macd height={PANEL_HEIGHT} />}
                </Fragment>
              )}
              {isLoaded &&
                (waiting ? [...marks, waiting] : marks).map((mark) => {
                  const { id, tool, price, ends } = mark;
                  if (tool === "alert") return null;
                  const isSelected = id === selectedId;
                  // Only the selected one moves. A drag that starts on another scrolls the chart.
                  const change =
                    mark === waiting
                      ? (place: MarkPlace) => finish(mark, place)
                      : isSelected
                        ? (place: MarkPlace) => move(id, place)
                        : undefined;
                  const shared = {
                    color: TOOLS[tool].color,
                    snap: true,
                    selected: isSelected,
                    onPress: () => {
                      putAway();
                      setSelectedId(id);
                    },
                    onDeselect: () => setSelectedId(null),
                  };
                  if (tool === "level") {
                    return (
                      <HorizontalLine
                        key={id}
                        {...shared}
                        value={price}
                        onChange={change && ((next) => change({ price: next }))}
                      />
                    );
                  }
                  const Tool = tool === "trend" ? TrendLine : FibonacciLevels;
                  return (
                    <Tool
                      key={id}
                      {...shared}
                      from={ends?.from}
                      to={ends?.to}
                      onChange={change && ((next) => change({ ends: next }))}
                    />
                  );
                })}
            </LiveChart>
            <Text style={styles.history} pointerEvents="none">{hint || HISTORY[historyState]}</Text>
          </View>
          <View style={styles.tools}>
            <ControlRow>
              {selected ? (
                <>
                  <Chip label={`Delete ${TOOLS[selected.tool].name}`} active={false} onPress={deleteSelected} />
                  <Chip label="Done" active={false} onPress={putAway} />
                </>
              ) : (
                <>
                  {DRAWN_TOOLS.map((tool) => (
                    <Chip
                      key={tool}
                      label={TOOLS[tool].label}
                      active={waiting?.tool === tool}
                      disabled={!isLoaded}
                      onPress={() => pickTool(tool)}
                    />
                  ))}
                  <Chip label="+ Alert" active={false} disabled={!isPriced} onPress={addAlert} />
                </>
              )}
            </ControlRow>
          </View>
        </>
      }
    >
      <ControlRow label="Indicators">
        <IndicatorChip label="Volume" value={isVolumeOn} onChange={setVolumeOn} disabled={isTrades} />
        <IndicatorChip label="RSI" value={isRsiOn} onChange={setRsiOn} disabled={isTrades} />
        <IndicatorChip label="MACD" value={isMacdOn} onChange={setMacdOn} disabled={isTrades} />
        <IndicatorChip label="Average 20" value={isAverageOn} onChange={setAverageOn} disabled={isTrades} />
        <IndicatorChip label="Bollinger" value={isBandsOn} onChange={setBandsOn} disabled={isTrades} />
        <IndicatorChip label="VWAP" value={isVwapOn} onChange={setVwapOn} disabled={isTrades} />
      </ControlRow>
      {isTrades && <Text style={styles.hint}>Indicators need candles or their line.</Text>}
      <ChipRow label="Market" options={COINS} value={coin} onChange={pickCoin} />
      <ControlRow label="Price axis">
        <ToggleChip label="Show percent change" value={isPercent} onChange={setPercent} />
      </ControlRow>
      <Text style={styles.hint}>
        Tap a drawing to move or delete it, or the tag of an alert to delete that. They are saved for each coin.
        Alerts work while this screen is open, for the coin it shows.
      </Text>
      <Text style={styles.hint}>
        Older candles load as you scroll back. Hyperliquid keeps the newest 5000 of each interval: three and a half
        days of 1m, seven months of 1h.
      </Text>
    </DemoScreen>
  );
}

const noop = () => {};

function IndicatorChip({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: boolean;
  onChange: (value: boolean) => void;
  disabled: boolean;
}) {
  return <Chip label={label} active={value && !disabled} disabled={disabled} onPress={() => onChange(!value)} />;
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: 4, gap: 4 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  price: { fontSize: 30, fontFamily: APP_FONT_FAMILY_SEMIBOLD },
  change: { fontSize: 14, fontFamily: APP_FONT_FAMILY_MEDIUM },
  detail: { color: colors.textMuted, fontSize: 12, fontFamily: APP_FONT_FAMILY },
  status: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  history: {
    position: "absolute", top: 4, left: 8,
    color: colors.textMuted, fontSize: 11, fontFamily: APP_FONT_FAMILY,
  },
  tools: { marginTop: 8 },
  crossing: { backgroundColor: TOOLS.alert.color, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 1, marginVertical: -1 },
  crossingText: { color: "#ffffff", fontSize: 13, lineHeight: 18, fontFamily: APP_FONT_FAMILY_SEMIBOLD },
  hint: { color: colors.textMuted, fontSize: 12, lineHeight: 18, fontFamily: APP_FONT_FAMILY, marginVertical: 8 },
});
