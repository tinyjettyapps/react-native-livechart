import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { FibonacciLevels, LiveChart, TrendLine, type Drawing } from "react-native-livechart";

import { Chip, ControlRow } from "../../demo-lib/ChipRow";
import { DemoScreen } from "../../demo-lib/DemoScreen";
import { APP_FONT_FAMILY } from "../../demo-lib/fonts";
import { ACCENT } from "../../demo-lib/shared";
import { APP_THEME, colors } from "../../demo-lib/theme";
import { useSimulatedChartData } from "../../sim/useSimulatedChartData";

const TOOLS = {
  trend: { Component: TrendLine, color: "#f59e0b" },
  fibonacci: { Component: FibonacciLevels, color: "#818cf8" },
};
type Tool = keyof typeof TOOLS;

/** A drawing without `ends` waits for the user's next drag. */
interface Item {
  id: number;
  tool: Tool;
  ends?: Drawing;
}

const CANDLE_SECONDS = 3;

export default function DrawingsScreen() {
  const [items, setItems] = useState<Item[]>([]);
  const { data, value, candles, liveCandle } = useSimulatedChartData({
    candleAggregation: true,
    tradeStream: false,
    candleWidth: CANDLE_SECONDS,
    historyRange: "1m", // a price every second
    historySpanSeconds: 300,
  });

  const waiting = items.find(({ ends }) => !ends)?.tool;
  // A second press on the same tool puts it away again.
  const pick = (tool: Tool) => {
    const drawn = items.filter(({ ends }) => ends);
    setItems(waiting === tool ? drawn : [...drawn, { id: Date.now(), tool }]);
  };
  const store = (id: number, ends: Drawing) =>
    setItems((all) => all.map((item) => (item.id === id ? { ...item, ends } : item)));

  return (
    <DemoScreen
      title="Drawings"
      description="Trend lines and Fibonacci levels anchored in time and price. Pick a tool, drag on the chart, then move the ends or the whole drawing."
      docs="guides/drawings"
      chartWrapperStyle={{ height: 420 }}
      chart={
        <View style={styles.chart}>
          <LiveChart
            data={data}
            value={value}
            mode="candle"
            candles={candles}
            liveCandle={liveCandle}
            candleWidth={CANDLE_SECONDS}
            timeWindow={120}
            theme={APP_THEME}
            accentColor={ACCENT}
            gradient={false}
            timeScroll={{ overscroll: 0.5 }}
            priceScroll
            zoom
          >
            {items.map(({ id, tool, ends }) => {
              const { Component, color } = TOOLS[tool];
              return (
                <Component
                  key={id}
                  from={ends?.from}
                  to={ends?.to}
                  onChange={(next) => store(id, next)}
                  color={color}
                />
              );
            })}
          </LiveChart>
        </View>
      }
    >
      <ControlRow label="Draw">
        <Chip label="Trend line" active={waiting === "trend"} onPress={() => pick("trend")} />
        <Chip label="Fibonacci" active={waiting === "fibonacci"} onPress={() => pick("fibonacci")} />
        <Chip label="Clear" active={false} disabled={items.length === 0} onPress={() => setItems([])} />
      </ControlRow>
      <Text style={styles.hint}>
        {waiting
          ? "Drag on the chart from one end to the other."
          : "Drag a round handle to move that end, or the line to move all of it. Drags anywhere else scroll the chart."}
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
