import { Group } from "@shopify/react-native-skia";
import { useDerivedValue } from "react-native-reanimated";
import type { MultiEngineState } from "../core/useLiveChartEngine";
import type { ChartPadding } from "../draw/line";
import { useCandlePaths } from "../hooks/useCandlePaths";
import { seriesCandleWidth } from "../math/seriesCandles";
import type { CandleMetrics, CandlePoint, LiveChartPalette, SeriesConfig } from "../types";
import { CandlePathBatch } from "./CandlePathBatch";

const NO_CANDLES: CandlePoint[] = [];

/** One series drawn as candles, in the slot `MultiSeriesStroke` gives a line. */
export function MultiSeriesCandles({
  index,
  engine,
  padding,
  config,
  palette,
  metrics,
}: {
  index: number;
  engine: MultiEngineState;
  padding: ChartPadding;
  /** React's copy of the series, for its colors. */
  config: SeriesConfig;
  palette: LiveChartPalette;
  metrics: CandleMetrics;
}) {
  const { series, seriesOpacities } = engine;
  const candles = useDerivedValue(() => series.get()[index]?.candles ?? NO_CANDLES);
  const liveCandle = useDerivedValue(() => series.get()[index]?.liveCandle ?? null);
  const width = useDerivedValue(() => {
    const item = series.get()[index];
    return item ? seriesCandleWidth(item) : 0;
  });
  const opacity = useDerivedValue(() => seriesOpacities.get()[index] ?? 0);
  const paths = useCandlePaths(engine, padding, candles, liveCandle, width, metrics);
  const { upColor, downColor } = config;

  return (
    <Group opacity={opacity}>
      <CandlePathBatch
        paths={paths}
        wickWidth={metrics.wickWidth}
        palette={{
          candleUp: upColor ?? palette.candleUp,
          wickUp: upColor ?? palette.wickUp,
          candleDown: downColor ?? palette.candleDown,
          wickDown: downColor ?? palette.wickDown,
        }}
      />
    </Group>
  );
}
