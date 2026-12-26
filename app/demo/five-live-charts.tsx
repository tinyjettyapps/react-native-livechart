import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { makeMutable, type SharedValue } from "react-native-reanimated";
import { LiveChart, LiveChartSeries, type LiveChartFrameStats } from "react-native-livechart";

import { Chip, ControlRow, ToggleChip } from "../../demo-lib/ChipRow";
import { DemoScreen } from "../../demo-lib/DemoScreen";
import { APP_FONT_FAMILY, APP_FONT_FAMILY_SEMIBOLD } from "../../demo-lib/fonts";
import { FrameMeter, type FrameMeterHandle } from "../../demo-lib/FrameMeter";
import { APP_THEME, colors } from "../../demo-lib/theme";
import { useCoinSeries } from "../../demo-lib/useCoinSeries";
import { useChartLink, type ChartLink } from "../../demo-lib/useChartLink";
import { useSimulatedChartData } from "../../sim/useSimulatedChartData";

/** Seeded history: one point per second, four windows of it to scroll through. */
const HISTORY_SECONDS = 1200;
const WINDOW_SECONDS = 300;
const CANDLE_SECONDS = 10;
const TRADES_PER_SECOND = 4;
/** The same for every chart, so that one time is at one place on all of them. */
const PRICE_GUTTER = 90;
const TIME_AXIS_HEIGHT = 28;
/** Tall enough to read. Five don't fit a phone screen, so the page scrolls. */
const CHART_HEIGHT = 180;
/** Room for the whole history at the live rate, so old history is not evicted. */
const MAX_POINTS = HISTORY_SECONDS * TRADES_PER_SECOND + 200;

const ASSETS = [
  { symbol: "BTC", name: "Bitcoin", price: 67_500, accent: "#f7931a" },
  { symbol: "ETH", name: "Ethereum", price: 3_500, accent: "#627eea" },
  { symbol: "SOL", name: "Solana", price: 180, accent: "#9945ff" },
  { symbol: "LINK", name: "Chainlink", price: 18, accent: "#0ea5e9" },
  { symbol: "AVAX", name: "Avalanche", price: 42, accent: "#e84142" },
  { symbol: "XRP", name: "XRP", price: 2.4, accent: "#64748b" },
  { symbol: "DOGE", name: "Dogecoin", price: 0.32, accent: "#c2a633" },
  { symbol: "ADA", name: "Cardano", price: 0.9, accent: "#2563eb" },
  { symbol: "DOT", name: "Polkadot", price: 7.2, accent: "#e6007a" },
  { symbol: "UNI", name: "Uniswap", price: 13, accent: "#ec4899" },
];

const [BTC, ETH, SOL] = ASSETS;

type Asset = (typeof ASSETS)[number];
type Mode = "line" | "candle";

const MODES: { value: Mode; label: string }[] = [
  { value: "line", label: "Line" },
  { value: "candle", label: "Candle" },
];

const COUNTS = [1, 3, 5, 10];

/** Which charts did any work in the last second. */
function RunningCount({ stats }: { stats: SharedValue<LiveChartFrameStats>[] }) {
  const [running, setRunning] = useState(stats.length);
  useEffect(() => {
    let last = stats.map((s) => s.get().frames);
    const timer = setInterval(() => {
      const frames = stats.map((s) => s.get().frames);
      setRunning(frames.filter((n, i) => n !== last[i]).length);
      last = frames;
    }, 1000);
    return () => clearInterval(timer);
  }, [stats]);
  return (
    <Text style={styles.running}>
      {`${running} of ${stats.length} charts running`}
    </Text>
  );
}

const FEED = {
  historyRange: "1m", // 1 s between seeded points
  historySpanSeconds: HISTORY_SECONDS,
  maxPoints: MAX_POINTS,
  tradesPerSecond: TRADES_PER_SECOND,
  // Irregular arrivals keep the feeds from ticking in lockstep.
  tradeArrivalJitter: 0.5,
} as const;

/** One chart with its own feed. Unmounting it stops the feed's timer. */
function FeedChart({
  asset,
  mode,
  paused,
  link,
  hasTimeAxis,
  pauseOffscreen,
  stats,
}: {
  asset: Asset;
  mode: Mode;
  paused: boolean;
  /** Shared by charts that move together. */
  link: ChartLink | undefined;
  hasTimeAxis: boolean;
  pauseOffscreen: boolean;
  stats: SharedValue<LiveChartFrameStats> | undefined;
}) {
  const { data, value, candles, liveCandle } = useSimulatedChartData({
    multiSeries: false,
    tradeStream: false,
    // Only candle mode pays for OHLC bucketing, so line mode measures line work.
    // Switching modes therefore reseeds the history.
    candleAggregation: mode === "candle",
    candleWidth: CANDLE_SECONDS,
    startValue: asset.price,
    ...FEED,
    paused,
  });

  return (
    <>
      <View style={styles.label}>
        <Text style={[styles.symbol, { color: asset.accent }]}>{asset.symbol}</Text>
        <Text style={styles.name} numberOfLines={1}>
          {asset.name}
        </Text>
      </View>
      <View style={styles.chart}>
        <LiveChart
          data={data}
          value={value}
          candles={candles}
          liveCandle={liveCandle}
          mode={mode}
          candleWidth={CANDLE_SECONDS}
          timeWindow={WINDOW_SECONDS}
          theme={APP_THEME}
          accentColor={asset.accent}
          paused={paused}
          autoSleep
          pauseOffscreen={pauseOffscreen}
          debugFrameStats={stats}
          timeScroll
          // Only the chart whose button is tapped would glide back; the others would jump.
          returnToLive={!link}
          zoom
          xAxis={hasTimeAxis}
          yAxis={{ scaleGesture: true, count: 4 }}
          insets={{ right: PRICE_GUTTER }}
          minHeight={hasTimeAxis ? CHART_HEIGHT + TIME_AXIS_HEIGHT : CHART_HEIGHT}
          viewport={link?.viewport}
          yRangeScale={link?.yRangeScale}
          scrub={{ sharedTime: link?.scrubTime }}
          // On every chart, as the page may have scrolled past the others.
          resetButton={{ size: 28, margin: 4 }}
        />
      </View>
    </>
  );
}

/** Three coins on one chart, linked with the charts of one coin. */
function CoinsChart({
  paused,
  link,
  pauseOffscreen,
}: {
  paused: boolean;
  link: ChartLink | undefined;
  pauseOffscreen: boolean;
}) {
  const series = useCoinSeries([BTC, ETH, SOL], { ...FEED, paused });

  return (
    <>
      <View style={styles.label}>
        {[BTC, ETH, SOL].map(({ symbol, accent }) => (
          <Text key={symbol} style={[styles.symbol, { color: accent }]}>{symbol}</Text>
        ))}
      </View>
      <View style={styles.chart}>
        <LiveChartSeries
          series={series}
          priceScale="percentage"
          timeWindow={WINDOW_SECONDS}
          theme={APP_THEME}
          paused={paused}
          autoSleep
          pauseOffscreen={pauseOffscreen}
          timeScroll
          returnToLive={!link}
          zoom
          xAxis={!link}
          legend={false}
          dot={{ valueLabel: false }}
          yAxis={{ scaleGesture: true }}
          insets={{ right: PRICE_GUTTER }}
          style={{ height: CHART_HEIGHT }}
          viewport={link?.viewport}
          yRangeScale={link?.yRangeScale}
          scrub={{ sharedTime: link?.scrubTime, seriesTooltip: true }}
        />
      </View>
    </>
  );
}

export default function FiveLiveChartsScreen() {
  const [mode, setMode] = useState<Mode>("line");
  const [count, setCount] = useState(5);
  const [paused, setPaused] = useState(false);
  const [isLinked, setIsLinked] = useState(true);
  const [showsCoins, setShowsCoins] = useState(false);
  const [pauseOffscreen, setPauseOffscreen] = useState(true);
  // Counting costs every chart a little each frame, so turn it off to judge speed.
  const [showsRunning, setShowsRunning] = useState(true);
  const [allStats] = useState(() =>
    ASSETS.map(() => makeMutable<LiveChartFrameStats>({ frames: 0, published: 0, skipped: 0 })),
  );
  const stats = useMemo(() => allStats.slice(0, count), [allStats, count]);
  const link = useChartLink();
  const meter = useRef<FrameMeterHandle>(null);
  // Linked charts show the same times, so the last one's axis is enough.
  const hasTimeAxis = (i: number) => !isLinked || i === count - 1;

  return (
    <DemoScreen
      title="Five live charts"
      description="Drag, pinch, hold to scrub, or drag the prices to stretch: linked charts all follow. Judge frame rate on a phone."
      pinned={
        <>
          <FrameMeter ref={meter} />
          {showsRunning && <RunningCount key={count} stats={stats} />}
        </>
      }
      chart={
        <>
          {showsCoins && (
            <View style={styles.cell}>
              <CoinsChart
                paused={paused}
                link={isLinked ? link : undefined}
                pauseOffscreen={pauseOffscreen}
              />
            </View>
          )}
          {ASSETS.slice(0, count).map((asset, i) => (
            <View key={asset.symbol} style={styles.cell}>
              <FeedChart
                asset={asset}
                mode={mode}
                paused={paused}
                link={isLinked ? link : undefined}
                hasTimeAxis={hasTimeAxis(i)}
                pauseOffscreen={pauseOffscreen}
                stats={showsRunning ? stats[i] : undefined}
              />
            </View>
          ))}
        </>
      }
    >
      <ControlRow>
        {MODES.map((m) => (
          <Chip
            key={m.value}
            label={m.label}
            active={mode === m.value}
            onPress={() => setMode(m.value)}
          />
        ))}
        <ToggleChip label="Linked" value={isLinked} onChange={setIsLinked} />
        <ToggleChip label="Several coins" value={showsCoins} onChange={setShowsCoins} />
        <ToggleChip label="Pause off screen" value={pauseOffscreen} onChange={setPauseOffscreen} />
        <ToggleChip label="Count running" value={showsRunning} onChange={setShowsRunning} />
        {COUNTS.map((n) => (
          <Chip
            key={n}
            label={n === 1 ? "1 chart" : `${n} charts`}
            active={count === n}
            onPress={() => setCount(n)}
          />
        ))}
        <Chip
          label={paused ? "Resume" : "Pause"}
          active={paused}
          onPress={() => setPaused(!paused)}
        />
        <Chip label="Reset stats" active={false} onPress={() => meter.current?.reset()} />
      </ControlRow>
    </DemoScreen>
  );
}

const styles = StyleSheet.create({
  cell: { flexDirection: "row" },
  label: { width: 52, justifyContent: "center" },
  symbol: { fontSize: 13, fontFamily: APP_FONT_FAMILY_SEMIBOLD },
  name: { color: colors.textFaint, fontSize: 9, fontFamily: APP_FONT_FAMILY },
  chart: { flex: 1 },
  running: { color: colors.textFaint, fontSize: 11, fontFamily: APP_FONT_FAMILY, paddingHorizontal: 4 },
});
