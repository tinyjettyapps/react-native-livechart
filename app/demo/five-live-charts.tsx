import { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { LiveChart } from "react-native-livechart";

import { Chip, ControlRow, ToggleChip } from "../../demo-lib/ChipRow";
import { DemoScreen } from "../../demo-lib/DemoScreen";
import { APP_FONT_FAMILY, APP_FONT_FAMILY_SEMIBOLD } from "../../demo-lib/fonts";
import { FrameMeter, type FrameMeterHandle } from "../../demo-lib/FrameMeter";
import { APP_THEME, colors } from "../../demo-lib/theme";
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
/** Room for the whole history at the live rate, so old history is not evicted. */
const MAX_POINTS = HISTORY_SECONDS * TRADES_PER_SECOND + 200;

const ASSETS = [
  { symbol: "BTC", name: "Bitcoin", price: 67_500, accent: "#f7931a" },
  { symbol: "ETH", name: "Ethereum", price: 3_500, accent: "#627eea" },
  { symbol: "SOL", name: "Solana", price: 180, accent: "#9945ff" },
  { symbol: "LINK", name: "Chainlink", price: 18, accent: "#0ea5e9" },
  { symbol: "AVAX", name: "Avalanche", price: 42, accent: "#e84142" },
];

type Asset = (typeof ASSETS)[number];
type Mode = "line" | "candle";

const MODES: { value: Mode; label: string }[] = [
  { value: "line", label: "Line" },
  { value: "candle", label: "Candle" },
];

const COUNTS = [1, 3, 5];

/** One chart with its own feed. Unmounting it stops the feed's timer. */
function FeedChart({
  asset,
  mode,
  paused,
  link,
  hasTimeAxis,
  hasResetButton,
}: {
  asset: Asset;
  mode: Mode;
  paused: boolean;
  /** Shared by charts that move together. */
  link: ChartLink | undefined;
  hasTimeAxis: boolean;
  hasResetButton: boolean;
}) {
  const { data, value, candles, liveCandle } = useSimulatedChartData({
    multiSeries: false,
    tradeStream: false,
    // Only candle mode pays for OHLC bucketing, so line mode measures line work.
    // Switching modes therefore reseeds the history.
    candleAggregation: mode === "candle",
    candleWidth: CANDLE_SECONDS,
    startValue: asset.price,
    historyRange: "1m", // 1 s between seeded points
    historySpanSeconds: HISTORY_SECONDS,
    maxPoints: MAX_POINTS,
    tradesPerSecond: TRADES_PER_SECOND,
    // Irregular arrivals keep the five feeds from ticking in lockstep.
    tradeArrivalJitter: 0.5,
    paused,
  });

  return (
    <>
      <View style={styles.label}>
        <Text style={[styles.symbol, { color: asset.accent }]}>
          {asset.symbol}
        </Text>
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
          timeScroll
          // Only the chart whose button is tapped would glide back; the others would jump.
          returnToLive={!link}
          zoom
          xAxis={hasTimeAxis}
          // Three prices fit a plot this low; the usual round ones would be one or none.
          yAxis={{ scaleGesture: true, count: 3, minGap: 18 }}
          insets={{ right: PRICE_GUTTER }}
          viewport={link?.viewport}
          yRangeScale={link?.yRangeScale}
          scrub={{ sharedTime: link?.scrubTime }}
          resetButton={hasResetButton ? { placement: "bottom-right", size: 28, margin: 4 } : false}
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
  const link = useChartLink();
  const meter = useRef<FrameMeterHandle>(null);
  // Linked charts show the same times, so the last one's axis is enough.
  const hasTimeAxis = (i: number) => !isLinked || i === count - 1;

  return (
    <DemoScreen
      title="Five live charts"
      description="Drag, pinch, hold to scrub, or drag the prices to stretch: linked charts all follow. Judge frame rate on a phone."
      chartWrapperStyle={styles.wrapper}
      chart={
        <>
          <FrameMeter ref={meter} />
          {ASSETS.map((asset, i) => (
            // Empty slots stay, so each chart draws at the same size at any count.
            <View key={asset.symbol} style={[styles.cell, hasTimeAxis(i) && styles.withTimeAxis]}>
              {i < count ? (
                <FeedChart
                  asset={asset}
                  mode={mode}
                  paused={paused}
                  link={isLinked ? link : undefined}
                  hasTimeAxis={hasTimeAxis(i)}
                  // One is enough to bring linked charts back.
                  hasResetButton={i === 0 || !isLinked}
                />
              ) : null}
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
        <Chip
          label="Reset stats"
          active={false}
          onPress={() => meter.current?.reset()}
        />
      </ControlRow>
    </DemoScreen>
  );
}

const styles = StyleSheet.create({
  // Outweighs the controls' `flex: 1` so the charts get most of a phone screen.
  wrapper: { flex: 5 },
  cell: { flex: 1, flexDirection: "row", alignItems: "stretch" },
  withTimeAxis: { flexBasis: TIME_AXIS_HEIGHT },
  label: { width: 52, justifyContent: "center" },
  symbol: { fontSize: 13, fontFamily: APP_FONT_FAMILY_SEMIBOLD },
  name: { color: colors.textFaint, fontSize: 9, fontFamily: APP_FONT_FAMILY },
  chart: { flex: 1 },
});
