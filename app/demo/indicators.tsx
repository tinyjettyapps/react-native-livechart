import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  Atr,
  BollingerBands,
  createIndicator,
  ema,
  LiveChart,
  Macd,
  MovingAverage,
  Rsi,
  Stochastic,
  Volume,
  Vwap,
  type CandlePoint,
  type LiveChartPoint,
} from "react-native-livechart";
import { useDerivedValue, useSharedValue } from "react-native-reanimated";

import { ChipRow, ControlRow, ToggleChip } from "../../demo-lib/ChipRow";
import { DemoScreen } from "../../demo-lib/DemoScreen";
import { APP_FONT_FAMILY } from "../../demo-lib/fonts";
import { ACCENT } from "../../demo-lib/shared";
import { APP_THEME, colors } from "../../demo-lib/theme";

const MODES = [
  { value: "candle", label: "Candles" },
  { value: "line", label: "Line" },
] as const;
const POSITIONS = [
  { value: "bottom", label: "Below" },
  { value: "top", label: "Above" },
] as const;
const COLORS = { average: "#f59e0b", bands: "#818cf8", vwap: "#ec4899", highest: "#14b8a6" };

const CANDLE_SECONDS = 5;
const VISIBLE_CANDLES = 45;
const HISTORY = 150;
const TICK_MS = 250;

/** An indicator of the app's own: the highest price of the last few candles. */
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

/** One made from built-in ones: how far a fast average is above a slow one, in percent. */
const Trend = createIndicator({
  params: { fast: 9, slow: 21 },
  label: ({ fast, slow }) => `Trend ${fast} ${slow}`,
  lookback: 0,
  inputs: ({ fast, slow }) => ({ fast: ema(fast), slow: ema(slow) }),
  value: (_prices, i, _params, { fast, slow }) => {
    "worklet";
    const quick = fast[i];
    const calm = slow[i];
    return quick === null || calm === null ? null : (quick / calm - 1) * 100;
  },
  type: "bars",
  panel: { height: 64 },
});

/**
 * A function of its own: the React Compiler moves a small callback out of a worklet that
 * is written inside a component, and a phone then refuses to call it.
 */
function closes(candles: CandlePoint[]): LiveChartPoint[] {
  "worklet";
  return candles.map(({ time, close }) => ({ time: time + CANDLE_SECONDS, value: close }));
}

const nextPrice = (price: number) => price * Math.exp((Math.random() - 0.5) * 0.004);

function withTrade(candles: CandlePoint[], time: number, price: number): CandlePoint[] {
  const start = Math.floor(time / CANDLE_SECONDS) * CANDLE_SECONDS;
  const size = Math.random() * 10;
  const last = candles[candles.length - 1];
  if (last?.time !== start) {
    const open = last?.close ?? price;
    const next = {
      time: start, open, high: Math.max(open, price), low: Math.min(open, price), close: price, volume: size,
    };
    return [...candles.slice(-HISTORY), next];
  }
  const { high, low, volume = 0 } = last;
  return [
    ...candles.slice(0, -1),
    { ...last, high: Math.max(high, price), low: Math.min(low, price), close: price, volume: volume + size },
  ];
}

function history(): CandlePoint[] {
  const now = Date.now() / 1000;
  let candles: CandlePoint[] = [];
  let price = 97_000;
  for (let time = now - HISTORY * CANDLE_SECONDS; time <= now; time += TICK_MS / 1000) {
    price = nextPrice(price);
    candles = withTrade(candles, time, price);
  }
  return candles;
}

export default function IndicatorsScreen() {
  const [mode, setMode] = useState<"candle" | "line">("candle");
  const [isAverageOn, setAverageOn] = useState(true);
  const [isBandsOn, setBandsOn] = useState(true);
  const [isVwapOn, setVwapOn] = useState(false);
  const [isHighestOn, setHighestOn] = useState(false);
  const [isVolumeOn, setVolumeOn] = useState(true);
  const [isRsiOn, setRsiOn] = useState(true);
  const [isMacdOn, setMacdOn] = useState(false);
  const [isStochasticOn, setStochasticOn] = useState(false);
  const [isAtrOn, setAtrOn] = useState(false);
  const [isTrendOn, setTrendOn] = useState(false);
  const [position, setPosition] = useState<"bottom" | "top">("bottom");

  const [initial] = useState(history);
  const candles = useSharedValue(initial.slice(0, -1));
  const liveCandle = useSharedValue<CandlePoint | null>(initial[initial.length - 1]);
  const value = useSharedValue(initial[initial.length - 1].close);
  const data = useDerivedValue(() => closes(candles.get()));

  useEffect(() => {
    let all = initial;
    const timer = setInterval(() => {
      const started = all[all.length - 1].time;
      all = withTrade(all, Date.now() / 1000, nextPrice(all[all.length - 1].close));
      const last = all[all.length - 1];
      if (last.time !== started) candles.set(all.slice(0, -1));
      liveCandle.set(last);
      value.set(last.close);
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [initial, candles, liveCandle, value]);

  return (
    <DemoScreen
      title="Indicators"
      description="Moving averages, volume, RSI, MACD, stochastic, ATR and your own formulas, added as children of the chart. Hold to read them all, or drag a panel's edge to resize it."
      docs="guides/indicators"
      chartWrapperStyle={{ height: 460 }}
      chart={
        <View style={styles.chart}>
          <LiveChart
            data={data}
            value={value}
            mode={mode}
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
            {isBandsOn && <BollingerBands period={20} color={COLORS.bands} />}
            {isAverageOn && <MovingAverage period={9} type="exponential" color={COLORS.average} />}
            {isVwapOn && <Vwap color={COLORS.vwap} strokeWidth={2} />}
            {isHighestOn && <Highest color={COLORS.highest} intervals={[4, 4]} />}
            {isVolumeOn && mode === "candle" && <Volume position={position} height={56} resizable />}
            {isRsiOn && <Rsi position={position} resizable />}
            {isMacdOn && <Macd position={position} resizable />}
            {isStochasticOn && <Stochastic position={position} resizable />}
            {isAtrOn && <Atr position={position} resizable />}
            {isTrendOn && <Trend position={position} resizable />}
          </LiveChart>
        </View>
      }
    >
      <ChipRow label="Chart" options={MODES} value={mode} onChange={setMode} />
      <ControlRow label="Panels">
        <ToggleChip label="Volume" value={isVolumeOn} onChange={setVolumeOn} />
        <ToggleChip label="RSI" value={isRsiOn} onChange={setRsiOn} />
        <ToggleChip label="MACD" value={isMacdOn} onChange={setMacdOn} />
        <ToggleChip label="Stochastic" value={isStochasticOn} onChange={setStochasticOn} />
        <ToggleChip label="ATR" value={isAtrOn} onChange={setAtrOn} />
        <ToggleChip label="Trend" value={isTrendOn} onChange={setTrendOn} />
      </ControlRow>
      <ChipRow label="Panels go" options={POSITIONS} value={position} onChange={setPosition} />
      <ControlRow label="On the price">
        <ToggleChip label="Average" value={isAverageOn} onChange={setAverageOn} />
        <ToggleChip label="Bollinger" value={isBandsOn} onChange={setBandsOn} />
        <ToggleChip label="VWAP" value={isVwapOn} onChange={setVwapOn} />
        <ToggleChip label="Highest 10" value={isHighestOn} onChange={setHighestOn} />
      </ControlRow>
      <Text style={styles.hint}>
        Highest 10 and Trend are made in this screen with createIndicator. VWAP and volume only show on candles, because a line has no volume.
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
