import { useKeepAwake } from "expo-keep-awake";
import { useEffect, useRef, useState } from "react";
import { AppState, Platform, StyleSheet, Text, TextInput, View } from "react-native";
import { LiveChart, MovingAverage, Rsi, TrendLine, type Drawing } from "react-native-livechart";
import Animated, { useAnimatedProps, useFrameCallback, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { Chip, ControlRow, ToggleChip } from "../../demo-lib/ChipRow";
import { DemoScreen } from "../../demo-lib/DemoScreen";
import { APP_FONT_FAMILY, APP_FONT_FAMILY_SEMIBOLD } from "../../demo-lib/fonts";
import {
  createPerformanceTest,
  formatMinute,
  formatProgress,
  recordTestFrame,
  TEST_MINUTES,
  verdict,
  type PerformanceTest,
} from "../../demo-lib/performanceTest";
import { APP_THEME, colors } from "../../demo-lib/theme";
import { useChartLink, type ChartLink } from "../../demo-lib/useChartLink";
import { useSimulatedChartData } from "../../sim/useSimulatedChartData";

const CANDLE_SECONDS = 5;
const WINDOW_SECONDS = 240;
const TRADES_PER_SECOND = 4;
const PROGRESS_MS = 1000;

const ASSETS = [
  { symbol: "BTC", price: 67_500, accent: "#f7931a", mode: "candle" },
  { symbol: "ETH", price: 3_500, accent: "#627eea", mode: "candle" },
  { symbol: "SOL", price: 180, accent: "#9945ff", mode: "line" },
  { symbol: "LINK", price: 18, accent: "#0ea5e9", mode: "line" },
  { symbol: "AVAX", price: 42, accent: "#e84142", mode: "line" },
] as const;
type Asset = (typeof ASSETS)[number];

/** The first chart carries everything; the rest a moving average. */
function CheckChart({
  asset,
  isBusiest,
  paused,
  link,
}: {
  asset: Asset;
  isBusiest: boolean;
  paused: boolean;
  link: ChartLink;
}) {
  const { data, value, candles, liveCandle } = useSimulatedChartData({
    tradeStream: false,
    candleAggregation: asset.mode === "candle",
    candleWidth: CANDLE_SECONDS,
    startValue: asset.price,
    historyRange: "1m", // a price every second
    historySpanSeconds: 2 * WINDOW_SECONDS,
    tradesPerSecond: TRADES_PER_SECOND,
    // Irregular arrivals keep the five feeds from ticking in lockstep.
    tradeArrivalJitter: 0.5,
    paused,
  });
  const [line, setLine] = useState<Drawing>(() => {
    const now = Date.now() / 1000;
    return {
      from: { time: now - 180, value: asset.price * 0.998 },
      to: { time: now - 30, value: asset.price * 1.002 },
    };
  });

  return (
    <View style={isBusiest ? styles.busiest : styles.cell}>
      <Text style={[styles.symbol, { color: asset.accent }]}>{asset.symbol}</Text>
      <LiveChart
        data={data}
        value={value}
        candles={candles}
        liveCandle={liveCandle}
        mode={asset.mode}
        candleWidth={CANDLE_SECONDS}
        timeWindow={WINDOW_SECONDS}
        theme={APP_THEME}
        accentColor={asset.accent}
        paused={paused}
        autoSleep
        timeScroll
        returnToLive={false}
        zoom
        yAxis={{ scaleGesture: true }}
        viewport={link.viewport}
        yRangeScale={link.yRangeScale}
        scrub={{ sharedTime: link.scrubTime }}
        resetButton={isBusiest}
      >
        <MovingAverage period={20} type="exponential" color="#14b8a6" />
        {isBusiest ? <Rsi height={40} resizable /> : null}
        {isBusiest ? <TrendLine from={line.from} to={line.to} onChange={setLine} color="#f59e0b" /> : null}
      </LiveChart>
    </View>
  );
}

const AnimatedTextInput = Animated.createAnimatedComponent(TextInput);

interface TestResult extends Pick<PerformanceTest, "minutes"> {
  refreshHz: number;
  jsFps: number;
}

/**
 * Measures while it is mounted, and is only mounted during a test: a frame callback
 * would keep the phone busy, and paused charts have to be able to rest.
 */
function RunningTest({ onEnd }: { onEnd: (result: TestResult | null) => void }) {
  useKeepAwake();
  const test = useSharedValue(createPerformanceTest());
  const progress = useSharedValue("Warming up…");
  const sinceProgress = useSharedValue(0);
  const isOver = useSharedValue(false);

  const js = useRef({ frames: 0, since: 0 });
  useEffect(() => {
    let handle = 0;
    const onFrame = (now: number) => {
      if (js.current.since === 0) js.current.since = now;
      else js.current.frames += 1;
      handle = requestAnimationFrame(onFrame);
    };
    handle = requestAnimationFrame(onFrame);
    return () => cancelAnimationFrame(handle);
  }, []);

  const finish = (minutes: TestResult["minutes"], refreshMs: number) => {
    const { frames, since } = js.current;
    onEnd(
      minutes.length > 0
        ? {
            minutes,
            refreshHz: Math.round(1000 / refreshMs),
            jsFps: (frames * 1000) / (performance.now() - since),
          }
        : null,
    );
  };

  useFrameCallback(({ timeSincePreviousFrame }) => {
    if (timeSincePreviousFrame === null || isOver.get()) return;
    // Changed in place: nothing listens to it.
    const current = test.get();
    if (recordTestFrame(current, timeSincePreviousFrame)) {
      isOver.set(true);
      scheduleOnRN(finish, current.minutes, current.recent.refreshMs);
      return;
    }
    const elapsed = sinceProgress.get() + timeSincePreviousFrame;
    sinceProgress.set(elapsed < PROGRESS_MS ? elapsed : 0);
    if (elapsed >= PROGRESS_MS) progress.set(formatProgress(current));
  });

  const stop = () => {
    const { minutes, recent } = test.get();
    finish(minutes, recent.refreshMs);
  };
  // No frames arrive in the background, so the rest would mean nothing.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") onEnd(null);
    });
    return () => subscription.remove();
  }, [onEnd]);

  const animatedProps = useAnimatedProps(() => ({ text: progress.get(), defaultValue: progress.get() }));
  return (
    <>
      <AnimatedTextInput
        testID="progress"
        editable={false}
        underlineColorAndroid="transparent"
        style={styles.progress}
        animatedProps={animatedProps}
      />
      <ControlRow>
        <Chip label="Stop" active={false} onPress={stop} />
      </ControlRow>
    </>
  );
}

function deviceName() {
  const { OS, Version, constants } = Platform;
  const model = OS === "android" ? ` · ${constants.Manufacturer} ${constants.Model}` : "";
  return `${{ ios: "iOS", android: "Android" }[OS as string] ?? OS} ${Version ?? ""}${model}`;
}

function Report({ result }: { result: TestResult }) {
  return (
    <View style={styles.report}>
      <Text style={styles.reportTitle}>{verdict(result)}</Text>
      {result.minutes.map((minute, i) => (
        <Text key={i} style={styles.reportLine}>
          Minute {i + 1}: {formatMinute(minute)}
        </Text>
      ))}
      <Text style={styles.reportLine}>JavaScript: {result.jsFps.toFixed(0)} fps</Text>
      <Text style={styles.reportLine}>
        {deviceName()} · {result.refreshHz} Hz screen
      </Text>
      {__DEV__ ? (
        <Text style={styles.warning}>Development build: a release build is much faster.</Text>
      ) : null}
    </View>
  );
}

export default function PerformanceCheckScreen() {
  const [isRunning, setIsRunning] = useState(false);
  const [paused, setPaused] = useState(false);
  const link = useChartLink();
  const [result, setResult] = useState<TestResult | null>(null);
  const [end] = useState(() => (next: TestResult | null) => {
    setResult(next);
    setIsRunning(false);
  });

  return (
    <DemoScreen
      title="Performance check"
      chartWrapperStyle={styles.wrapper}
      chart={
        result ? (
          <Report result={result} />
        ) : (
          ASSETS.map((asset, i) => (
            <CheckChart key={asset.symbol} asset={asset} isBusiest={i === 0} paused={paused} link={link} />
          ))
        )
      }
    >
      {isRunning ? (
        <RunningTest onEnd={end} />
      ) : (
        <>
          <ControlRow>
            <Chip
              label={result ? "Run again" : `Start the ${TEST_MINUTES}-minute test`}
              active
              onPress={() => {
                setPaused(false);
                setResult(null);
                setIsRunning(true);
              }}
            />
            {result ? null : <ToggleChip label="Pause prices" value={paused} onChange={setPaused} />}
          </ControlRow>
          <Text style={styles.hint}>
            {result
              ? "Take a screenshot, and note whether the phone feels warm."
              : "Unplug the phone, turn off low-power mode, and leave this screen open during the test. Paused charts should let the phone cool down."}
          </Text>
        </>
      )}
    </DemoScreen>
  );
}

const text = { color: colors.text, fontFamily: APP_FONT_FAMILY, fontSize: 14 } as const;

const styles = StyleSheet.create({
  // Outweighs the controls' `flex: 1` so the charts get most of a phone screen.
  wrapper: { flex: 5 },
  busiest: { flex: 2 },
  cell: { flex: 1 },
  symbol: { fontSize: 11, fontFamily: APP_FONT_FAMILY_SEMIBOLD, position: "absolute", top: 2, left: 4, zIndex: 1 },
  progress: { ...text, padding: 0, marginBottom: 8, fontVariant: ["tabular-nums"] },
  hint: { ...text, color: colors.textMuted, fontSize: 12, lineHeight: 18 },
  report: { flex: 1, justifyContent: "center", gap: 10, paddingHorizontal: 4 },
  reportTitle: { ...text, fontFamily: APP_FONT_FAMILY_SEMIBOLD, fontSize: 18, lineHeight: 25, marginBottom: 6 },
  reportLine: { ...text, fontVariant: ["tabular-nums"] },
  warning: { ...text, color: "#dc2626" },
});
