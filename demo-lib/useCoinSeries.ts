import type { SeriesConfig } from "react-native-livechart";
import { useDerivedValue, type SharedValue } from "react-native-reanimated";

import {
  useSimulatedChartData,
  type SimulatedChartOptions,
} from "../sim/useSimulatedChartData";

interface Coin {
  symbol: string;
  price: number;
  accent: string;
}

/** Three simulated coins as one `series`, each with its own feed. */
export function useCoinSeries(
  coins: readonly [Coin, Coin, Coin],
  options: SimulatedChartOptions,
): SharedValue<SeriesConfig[]> {
  const base = { ...options, multiSeries: false, tradeStream: false, candleAggregation: false };
  const a = useSimulatedChartData({ ...base, startValue: coins[0].price });
  const b = useSimulatedChartData({ ...base, startValue: coins[1].price });
  const c = useSimulatedChartData({ ...base, startValue: coins[2].price });
  const feeds = [a, b, c].map(({ data, value }, i) => ({
    data,
    value,
    id: coins[i].symbol,
    color: coins[i].accent,
  }));
  return useDerivedValue(() => {
    const series: SeriesConfig[] = [];
    // A callback that captures nothing would leave the worklet, and crash on a phone.
    for (const { id, color, data, value } of feeds) {
      series.push({ id, label: id, color, data: data.get(), value: value.get() });
    }
    return series;
  });
}
