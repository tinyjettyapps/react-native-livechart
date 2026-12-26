import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  FibonacciLevels,
  HorizontalLine,
  LiveChart,
  Measure,
  Rectangle,
  TrendLine,
  type Drawing,
} from "react-native-livechart";

import { Chip, ControlRow } from "../../demo-lib/ChipRow";
import { DemoScreen } from "../../demo-lib/DemoScreen";
import { APP_FONT_FAMILY } from "../../demo-lib/fonts";
import { ACCENT } from "../../demo-lib/shared";
import { APP_THEME, colors } from "../../demo-lib/theme";
import { useSimulatedChartData } from "../../sim/useSimulatedChartData";

/** Between two points. A measurement picks its own color. */
const TOOLS = {
  trend: { Component: TrendLine, color: "#f59e0b" },
  rectangle: { Component: Rectangle, color: "#38bdf8" },
  measure: { Component: Measure, color: undefined },
  fibonacci: { Component: FibonacciLevels, color: "#818cf8" },
};
type Tool = keyof typeof TOOLS | "level";

const CHIPS: { tool: Tool; label: string }[] = [
  { tool: "trend", label: "Trend line" },
  { tool: "level", label: "Price level" },
  { tool: "rectangle", label: "Rectangle" },
  { tool: "measure", label: "Measure" },
  { tool: "fibonacci", label: "Fibonacci" },
];

/** Where a drawing is: a price for a level, two ends for the others. */
type Place = { price?: number; ends?: Drawing };

/** Without a place it waits for the user's next drag. */
interface Item extends Place {
  id: number;
  tool: Tool;
}

const isPlaced = ({ price, ends }: Item) => price !== undefined || ends !== undefined;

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

  const waiting = items.find((item) => !isPlaced(item))?.tool;
  // A second press on the same tool puts it away again.
  const pick = (tool: Tool) => {
    const drawn = items.filter(isPlaced);
    const id = Math.max(0, ...drawn.map((item) => item.id)) + 1;
    setItems(waiting === tool ? drawn : [...drawn, { id, tool }]);
  };
  const store = (id: number, place: Place) =>
    setItems((all) => all.map((item) => (item.id === id ? { ...item, ...place } : item)));

  return (
    <DemoScreen
      title="Drawings"
      description="Lines, boxes, measurements and Fibonacci levels anchored in time and price. Pick a tool, drag on the chart, then move the ends or the whole drawing."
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
            {items.map(({ id, tool, price, ends }) => {
              if (tool === "level") {
                return (
                  <HorizontalLine
                    key={id}
                    value={price}
                    onChange={(next) => store(id, { price: next })}
                    color="#f43f5e"
                  />
                );
              }
              const { Component, color } = TOOLS[tool];
              return (
                <Component
                  key={id}
                  from={ends?.from}
                  to={ends?.to}
                  onChange={(next) => store(id, { ends: next })}
                  color={color}
                />
              );
            })}
          </LiveChart>
        </View>
      }
    >
      <ControlRow label="Draw">
        {CHIPS.map(({ tool, label }) => (
          <Chip key={tool} label={label} active={waiting === tool} onPress={() => pick(tool)} />
        ))}
        <Chip label="Clear" active={false} disabled={items.length === 0} onPress={() => setItems([])} />
      </ControlRow>
      <Text style={styles.hint}>
        {waiting === "level"
          ? "Press the chart and drag to the price."
          : waiting
            ? "Drag on the chart from one end to the other."
            : "Drag a round handle to move that end, or a line or edge to move all of it. Drags anywhere else, also inside a box, scroll the chart."}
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
