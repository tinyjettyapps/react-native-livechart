import { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  LiveChart,
  LiveChartSeries,
  type PriceCrossEvent,
  type ReferenceLine,
} from "react-native-livechart";

import { Chip, ControlRow, ToggleChip } from "../../demo-lib/ChipRow";
import { DemoScreen } from "../../demo-lib/DemoScreen";
import { APP_FONT_FAMILY } from "../../demo-lib/fonts";
import { ACCENT } from "../../demo-lib/shared";
import { APP_THEME, colors } from "../../demo-lib/theme";
import { useCoinSeries } from "../../demo-lib/useCoinSeries";
import { useSimulatedChartData } from "../../sim/useSimulatedChartData";

const UP = "#34d399";
const DOWN = "#f87171";
const TICK = 0.01;
/** How far from the price a new alert starts, as a fraction of it. */
const DISTANCE = 0.002;
const MAX_LOG = 8;
const FEED = { tradeStream: false, historyRange: "1m", historySpanSeconds: 120 } as const;
/** Close in price, so that one line can be crossed by all. */
const COINS = [
  { symbol: "AAA", price: 100, accent: "#f7931a" },
  { symbol: "BBB", price: 100.2, accent: "#627eea" },
  { symbol: "CCC", price: 99.8, accent: "#22c55e" },
] as const;

interface Alert {
  id: number;
  value: number;
}

export default function PriceAlertsScreen() {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [log, setLog] = useState<(PriceCrossEvent & { id: number })[]>([]);
  const [hasCoins, setHasCoins] = useState(false);
  const nextId = useRef(1);
  const { data, value } = useSimulatedChartData(FEED);
  const series = useCoinSeries(COINS, FEED);

  // One above the price, the next one below it.
  const add = () => {
    const id = nextId.current++;
    const side = alerts.length % 2 === 0 ? 1 : -1;
    const price = hasCoins ? series.get()[0].value : value.get();
    const at = Math.round((price * (1 + side * DISTANCE)) / TICK) * TICK;
    setAlerts((all) => [...all, { id, value: at }]);
  };
  const move = (id: number, at: number) =>
    setAlerts((all) => all.map((alert) => (alert.id === id ? { ...alert, value: at } : alert)));
  const remove = (id: number) => setAlerts((all) => all.filter((alert) => alert.id !== id));
  // A real app would show a notification here, or remove the alert.
  const report = (event: PriceCrossEvent) => {
    const id = nextId.current++;
    setLog((all) => [{ ...event, id }, ...all].slice(0, MAX_LOG));
  };

  const referenceLines = alerts.map(
    (alert): ReferenceLine => ({
      id: String(alert.id),
      value: alert.value,
      color: "#f59e0b",
      badge: { icon: "●", text: false },
      valueBadge: true,
      draggable: !hasCoins, // `LiveChart` only
      snap: TICK,
      onCommit: (at) => move(alert.id, at),
      onCross: report,
    }),
  );

  return (
    <DemoScreen
      title="Price alerts"
      description="Add a line near the price and drag it where you want it. Each time the price crosses it, the app is told. With several coins, where lines stay put, it is told which one."
      docs="guides/price-alerts"
      chartWrapperStyle={{ height: 360 }}
      chart={
        <View style={styles.chart}>
          {hasCoins ? (
            <LiveChartSeries
              series={series}
              timeWindow={60}
              timeScroll
              zoom
              theme={APP_THEME}
              dot={{ valueLabel: true }}
              referenceLines={referenceLines}
            />
          ) : (
            <LiveChart
              data={data}
              value={value}
              timeWindow={60}
              timeScroll
              zoom
              resetButton
              theme={APP_THEME}
              accentColor={ACCENT}
              referenceLines={referenceLines}
            />
          )}
        </View>
      }
    >
      <ControlRow label="Alerts">
        <ToggleChip label="Several coins" value={hasCoins} onChange={setHasCoins} />
        <Chip label="Add alert" active={false} onPress={add} />
        {alerts.map((alert) => (
          <Chip
            key={alert.id}
            label={`Remove ${alert.value.toFixed(2)}`}
            active
            onPress={() => remove(alert.id)}
          />
        ))}
      </ControlRow>
      <ControlRow label="Crossings">
        {log.length === 0 ? (
          <Text style={styles.text}>
            {alerts.length === 0 ? "Add an alert first." : "Waiting for the price to cross a line."}
          </Text>
        ) : (
          <View>
            {log.map(({ id, direction, value: at, price, seriesId }) => (
              <Text key={id} style={[styles.text, { color: direction === "up" ? UP : DOWN }]}>
                {`${seriesId ? `${seriesId}: ` : ""}${direction === "up" ? "Rose above" : "Fell below"} ${at.toFixed(2)}, now ${price.toFixed(2)}`}
              </Text>
            ))}
          </View>
        )}
      </ControlRow>
    </DemoScreen>
  );
}

const styles = StyleSheet.create({
  chart: { flex: 1 },
  text: { color: colors.textMuted, fontSize: 12, lineHeight: 20, fontFamily: APP_FONT_FAMILY },
});
