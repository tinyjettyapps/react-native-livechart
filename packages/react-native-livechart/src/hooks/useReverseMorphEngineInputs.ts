import { useRef } from "react";
import {
  useAnimatedReaction,
  useDerivedValue,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import {
  hasCandleChartData,
  hasLineChartData,
  hasMultiSeriesChartData,
} from "../core/chartDataPresence";
import { withCandleCloses } from "../math/seriesCandles";
import type { CandlePoint, LiveChartPoint, SeriesConfig } from "../types";

const STASH_MORPH_EPS = 0.01;

/**
 * Publish `next` even when it is the object already held. An app's in-place
 * `modify()` keeps the same reference, which a plain `set` treats as no change.
 */
export function publish<T>(target: SharedValue<T>, next: T) {
  "worklet";
  if (target.get() === next) target.modify(undefined, true);
  else target.set(next);
}

/**
 * The live price as the chart should see it: `value` itself, or with a `frameGate` a
 * copy that stands still while the gate is closed. Many overlays take the price as an
 * input, so without this each new one would redraw a chart that is meant to be still.
 */
export function useHeldValue(
  value: SharedValue<number>,
  frameGate: SharedValue<boolean> | undefined,
): SharedValue<number> {
  const cacheRef = useRef<{ last: number | null }>({ last: null });
  // Ungated charts connect to nothing here.
  const source = frameGate ? value : null;
  const held = useDerivedValue(() => {
    const cache = cacheRef.current;
    if (!source) return 0;
    if (cache.last === null || frameGate?.get() !== false) cache.last = source.get();
    return cache.last;
  }, [source, frameGate]);
  return frameGate ? held : value;
}

/**
 * While `morphT` animates down after data clears, keep feeding the engine the
 * last stashed line/candle snapshot.
 */
export function useSingleChartReverseMorphInputs({
  isCandle,
  data,
  candles,
  liveCandle,
  hasData,
  morphT,
  frameGate,
}: {
  isCandle: boolean;
  data: SharedValue<LiveChartPoint[]>;
  candles: SharedValue<CandlePoint[]> | undefined;
  liveCandle: SharedValue<CandlePoint | null> | undefined;
  hasData: SharedValue<boolean>;
  morphT: SharedValue<number>;
  /**
   * While `false`, new prices wait here, so nothing that draws them runs. Opening it
   * publishes the latest ones.
   */
  frameGate?: SharedValue<boolean>;
}): {
  lineEngineData: SharedValue<LiveChartPoint[]>;
  candlesEngine: SharedValue<CandlePoint[]>;
  liveEngine: SharedValue<CandlePoint | null>;
} {
  const lineStash = useSharedValue<LiveChartPoint[]>([]);
  const candleStash = useSharedValue<CandlePoint[]>([]);
  const lineEngineData = useSharedValue<LiveChartPoint[]>([]);
  const candlesEngine = useSharedValue<CandlePoint[]>([]);
  const liveEngine = useSharedValue<CandlePoint | null>(null);

  // One reaction per output, each reading only its own source, so a live-candle
  // or price tick doesn't republish the finished candles.
  // Candle charts read the line's prices straight from the app, unless they can stop.
  const followsData = !isCandle || frameGate !== undefined;
  useAnimatedReaction(
    () =>
      !followsData
        ? null
        : { has: hasData.get(), m: morphT.get(), d: data.get(), held: frameGate?.get() === false },
    (curr) => {
      "worklet";
      // The first prices go through, so a chart that starts off screen has some.
      if (!curr || (curr.held && lineEngineData.get().length > 0)) return;
      if (isCandle) {
        publish(lineEngineData, curr.d);
      } else if (curr.has && hasLineChartData(curr.d)) {
        lineStash.set(curr.d.slice());
        publish(lineEngineData, curr.d);
      } else if (
        !curr.has &&
        curr.m > STASH_MORPH_EPS &&
        hasLineChartData(lineStash.get())
      ) {
        lineEngineData.set(lineStash.get());
      } else {
        publish(lineEngineData, curr.d);
      }
    },
    [isCandle, followsData, data, hasData, morphT, frameGate],
  );

  useAnimatedReaction(
    () =>
      isCandle
        ? { has: hasData.get(), m: morphT.get(), c: candles?.get(), held: frameGate?.get() === false }
        : null,
    (curr) => {
      "worklet";
      if (!curr || (curr.held && candlesEngine.get().length > 0)) return;
      const cArr = curr.c;
      if (curr.has && hasCandleChartData(cArr) && cArr) {
        candleStash.set(cArr.slice());
        publish(candlesEngine, cArr);
      } else if (
        !curr.has &&
        curr.m > STASH_MORPH_EPS &&
        hasCandleChartData(candleStash.get())
      ) {
        candlesEngine.set(candleStash.get());
      } else {
        publish(candlesEngine, cArr ?? []);
      }
    },
    [isCandle, candles, hasData, morphT, frameGate],
  );

  useAnimatedReaction(
    () =>
      isCandle
        ? {
            has: hasData.get(),
            m: morphT.get(),
            lc: liveCandle?.get() ?? null,
            held: frameGate?.get() === false,
          }
        : null,
    (curr) => {
      "worklet";
      if (!curr || (curr.held && liveEngine.get() !== null)) return;
      const showsStash =
        !curr.has &&
        curr.m > STASH_MORPH_EPS &&
        hasCandleChartData(candleStash.get());
      publish(liveEngine, showsStash ? null : curr.lc);
    },
    [isCandle, liveCandle, hasData, morphT, frameGate],
  );

  return { lineEngineData, candlesEngine, liveEngine };
}

function snapshotSeriesWorklet(s: SeriesConfig[]): SeriesConfig[] {
  "worklet";
  const out: SeriesConfig[] = [];
  for (let i = 0; i < s.length; i++) {
    const x = s[i];
    out.push({ ...x, data: x.data.slice() });
  }
  return out;
}

export function useMultiSeriesReverseMorphInputs({
  series,
  hasData,
  morphT,
}: {
  series: SharedValue<SeriesConfig[]>;
  hasData: SharedValue<boolean>;
  morphT: SharedValue<number>;
}): SharedValue<SeriesConfig[]> {
  const seriesStash = useSharedValue<SeriesConfig[]>([]);
  const effectiveSeries = useSharedValue<SeriesConfig[]>([]);

  useAnimatedReaction(
    () => ({
      has: hasData.get(),
      m: morphT.get(),
      live: series.get(),
    }),
    (curr) => {
      "worklet";
      const live = withCandleCloses(curr.live);
      const anyReady = hasMultiSeriesChartData(live);

      if (curr.has && anyReady) {
        seriesStash.set(snapshotSeriesWorklet(live));
        effectiveSeries.set(live);
      } else {
        const stash = seriesStash.get();
        const stashReady = hasMultiSeriesChartData(stash);

        if (!curr.has && curr.m > STASH_MORPH_EPS && stashReady) {
          effectiveSeries.set(seriesStash.get());
        } else {
          effectiveSeries.set(live);
        }
      }
    },
    [series, hasData, morphT],
  );

  return effectiveSeries;
}
