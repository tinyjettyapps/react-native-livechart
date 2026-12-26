import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  LiveChart,
  LiveChartSeries,
  type CandlePoint,
  type LiveChartPoint,
  type PriceScaleMode,
  type SeriesConfig,
} from "react-native-livechart";
import { useSharedValue } from "react-native-reanimated";

import { ChipRow, ControlRow, ToggleChip } from "../../demo-lib/ChipRow";
import { DemoScreen } from "../../demo-lib/DemoScreen";
import { APP_FONT_FAMILY } from "../../demo-lib/fonts";
import { ACCENT } from "../../demo-lib/shared";
import { APP_THEME, colors } from "../../demo-lib/theme";

type Chart = "line" | "candle" | "compare";

const SCALES = [
  { value: "linear", label: "Linear" },
  { value: "logarithmic", label: "Log" },
  { value: "percentage", label: "Percent" },
  { value: "indexedTo100", label: "Index 100" },
] as const;
const CHARTS = [
  { value: "line", label: "Line" },
  { value: "candle", label: "Candles" },
  { value: "compare", label: "Compare" },
] as const;
const BASES = [
  { value: true, label: "First on screen" },
  { value: false, label: "First point" },
];
const HINTS: Record<PriceScaleMode, string> = {
  linear: "Equal prices are equally tall. The early moves of a coin that grew 30× are flat.",
  logarithmic: "Equal percentage moves are equally tall, so early and late moves can be compared.",
  percentage: "Change since a first price. In Compare, each asset starts at 0%.",
  indexedTo100: "The first price reads 100. In Compare, each asset starts at 100.",
};

const POINTS = 240;
const CANDLE_SECONDS = 6;
const ASSETS = [
  { id: "BTC", start: 97_000, growth: 1.06, noise: 0.004, color: "#f59e0b" },
  { id: "ETH", start: 3_400, growth: 1.11, noise: 0.008, color: "#6366f1" },
  { id: "SOL", start: 180, growth: 0.94, noise: 0.012, color: "#22c55e" },
];

const wiggle = (noise: number) => Math.exp((Math.random() - 0.5) * noise);

function walk(start: number, growth: number, noise: number): LiveChartPoint[] {
  const now = Date.now() / 1000;
  const step = Math.pow(growth, 1 / POINTS);
  let value = start;
  return Array.from({ length: POINTS }, (_, i) => {
    const point = { time: now - (POINTS - 1 - i), value };
    value *= step * wiggle(noise);
    return point;
  });
}

function toCandles(points: LiveChartPoint[]): CandlePoint[] {
  const candles: CandlePoint[] = [];
  for (const { time, value } of points) {
    const start = Math.floor(time / CANDLE_SECONDS) * CANDLE_SECONDS;
    const last = candles[candles.length - 1];
    if (last?.time === start) {
      last.high = Math.max(last.high, value);
      last.low = Math.min(last.low, value);
      last.close = value;
    } else {
      candles.push({ time: start, open: value, high: value, low: value, close: value });
    }
  }
  return candles;
}

export default function PriceScaleScreen() {
  const [scale, setScale] = useState<PriceScaleMode>("logarithmic");
  const [chart, setChart] = useState<Chart>("line");
  const [isBaseVisible, setBaseVisible] = useState(true);
  const [isGestureOn, setGestureOn] = useState(true);

  const [initial] = useState(() => {
    const coin = walk(8, 30, 0.12);
    return {
      coin,
      candles: toCandles(coin),
      assets: ASSETS.map(({ id, start, growth, noise, color }): SeriesConfig => {
        const data = walk(start, growth, noise);
        return { id, label: id, color, data, value: data[data.length - 1].value };
      }),
    };
  });
  const data = useSharedValue(initial.coin);
  const value = useSharedValue(initial.coin[POINTS - 1].value);
  const candles = useSharedValue(initial.candles);
  const series = useSharedValue(initial.assets);

  useEffect(() => {
    let points = initial.coin;
    let assets = initial.assets;
    const timer = setInterval(() => {
      const time = Date.now() / 1000;
      const next = points[points.length - 1].value * wiggle(0.06);
      points = [...points.slice(-2 * POINTS), { time, value: next }];
      assets = assets.map((asset, i) => {
        const price = asset.value * wiggle(ASSETS[i].noise);
        return { ...asset, value: price, data: [...asset.data.slice(-2 * POINTS), { time, value: price }] };
      });
      data.set(points);
      value.set(next);
      candles.set(toCandles(points));
      // Legend chips write `visible` into the shared value, so keep it.
      series.set(series.get().map((asset, i) => ({ ...assets[i], visible: asset.visible })));
    }, 1000);
    return () => clearInterval(timer);
  }, [initial, data, value, candles, series]);

  const isRebased = scale === "percentage" || scale === "indexedTo100";
  const common = {
    theme: APP_THEME,
    yAxis: { scaleGesture: isGestureOn },
  };

  return (
    <DemoScreen
      title="Price scale"
      description="Linear, logarithmic, percentage and indexed price axes, on one asset or several."
      docs="guides/price-scale"
      chart={
        <View style={styles.chart}>
          {chart === "compare" ? (
            <LiveChartSeries
              {...common}
              priceScale={isBaseVisible ? { mode: scale, base: "visible" } : scale}
              timeWindow={POINTS / 2}
              timeScroll
              zoom
              series={series}
              dot={{ valueLabel: true }}
              referenceLines={scale === "percentage" ? [{ value: 0, label: "Start" }] : undefined}
            />
          ) : (
            <LiveChart
              {...common}
              priceScale={scale}
              timeWindow={POINTS}
              accentColor={ACCENT}
              data={data}
              value={value}
              mode={chart}
              candles={candles}
              candleWidth={CANDLE_SECONDS}
              scrub={{ freeCrosshair: true }}
            />
          )}
        </View>
      }
    >
      <ChipRow label="Scale" options={SCALES} value={scale} onChange={setScale} />
      <ChipRow label="Chart" options={CHARTS} value={chart} onChange={setChart} />
      {chart === "compare" && isRebased && (
        <ChipRow label="Measure from" options={BASES} value={isBaseVisible} onChange={setBaseVisible} />
      )}
      <ControlRow>
        <ToggleChip label="Drag price axis to scale" value={isGestureOn} onChange={setGestureOn} />
      </ControlRow>
      <Text style={styles.hint}>{HINTS[scale]}</Text>
      {chart === "compare" && isRebased && (
        <Text style={styles.hint}>
          {isBaseVisible
            ? "Drag or pinch the chart: the lines always start together at its left edge."
            : "Drag or pinch the chart: each line keeps the first point of its history as its start."}
        </Text>
      )}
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
