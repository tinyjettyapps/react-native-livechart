import { useEffect, useMemo, useRef, useState } from "react";
import {
  makeMutable,
  startMapper,
  stopMapper,
  useDerivedValue,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnUI } from "react-native-worklets";

import { formatTime as defaultFormatTime } from "../lib/format";
import {
  makeChartHistory,
  normalizeClosedHours,
  toChartCandle,
  toChartMarkers,
  toChartSpan,
  toChartTime,
  toRealCandle,
  toRealGap,
  toRealMarker,
  toRealTime,
  updateChartHistory,
  type ChartHistory,
  type ClosedHours,
} from "../math/closedHours";
import { referenceLineForm } from "../math/referenceLines";
import type {
  CandlePoint,
  ChartGap,
  ChartOverlayContext,
  ChartScale,
  LiveChartPoint,
  LiveChartProps,
  Marker,
  ReferenceLine,
  TooltipRenderProps,
} from "../types";
import { timeToX, xToTime } from "./overlayScale";
import { publish } from "./useReverseMorphEngineInputs";

/**
 * `closedHours`: the bridge between the app's real times and the chart time the
 * engine runs in (see {@link ClosedHours}). Everything the app passes in is
 * converted here on the way to the chart, everything carrying a time is converted
 * back on the way out, and the rest of the chart never knows. Only the engine's
 * clock and the time axis take the timeline itself. A chart without
 * `closedHours` gets its own props back and registers nothing.
 */

/** The app's live inputs in chart time. */
interface ChartFeeds {
  data: SharedValue<LiveChartPoint[]>;
  candles: SharedValue<CandlePoint[]>;
  liveCandle: SharedValue<CandlePoint | null>;
  markers: SharedValue<Marker[]>;
  threshold: SharedValue<LiveChartPoint[]>;
  viewEnd: SharedValue<number | null>;
}

type Cache = SharedValue<ChartHistory<LiveChartPoint | CandlePoint> | null>;

function convertHistory<T extends LiveChartPoint | CandlePoint>(
  source: T[],
  closed: ClosedHours,
  cache: Cache | null,
  candle: boolean,
): T[] {
  "worklet";
  let history = cache?.get() as ChartHistory<T> | null | undefined;
  if (!history) {
    history = makeChartHistory<T>();
    cache?.set(history as ChartHistory<LiveChartPoint | CandlePoint>);
  }
  return updateChartHistory(history, source, closed, candle).open;
}

function convertPoints(
  source: LiveChartPoint[],
  closed: ClosedHours,
  cache: Cache | null,
) {
  "worklet";
  return convertHistory(source, closed, cache, false);
}

function convertCandles(
  source: CandlePoint[],
  closed: ClosedHours,
  cache: Cache | null,
) {
  "worklet";
  return convertHistory(source, closed, cache, true);
}

function convertLiveCandle(source: CandlePoint | null, closed: ClosedHours) {
  "worklet";
  return toChartCandle(closed, source);
}

function convertMarkers(source: Marker[], closed: ClosedHours) {
  "worklet";
  return toChartMarkers(closed, source);
}

function convertViewEnd(end: number | null, closed: ClosedHours) {
  "worklet";
  return end === null ? null : toChartTime(closed, end);
}

/** Pass the props to seed the feeds, so the first paint already has the data. */
function makeFeeds(props?: LiveChartProps, closed?: ClosedHours): ChartFeeds {
  const seed = <T,>(
    source: SharedValue<T> | undefined,
    convert: (source: T, closed: ClosedHours, cache: null) => T,
    empty: T,
  ) =>
    makeMutable(source && closed ? convert(source.get(), closed, null) : empty);
  return {
    data: seed(props?.data, convertPoints, []),
    candles: seed(props?.candles, convertCandles, []),
    liveCandle: seed(props?.liveCandle, convertLiveCandle, null),
    markers: seed(props?.markers, convertMarkers, []),
    threshold: seed(props?.threshold?.series, convertPoints, []),
    viewEnd: seed(
      (props?.viewport || undefined)?.end,
      convertViewEnd,
      null,
    ),
  };
}

/**
 * Keep `target` holding `source` in chart time. The mapper names its output, so
 * Reanimated runs it ahead of everything that reads the converted value.
 */
function useFeed<T>(
  source: SharedValue<T> | undefined,
  target: SharedValue<T> | undefined,
  closed: ClosedHours | null,
  convert: (source: T, closed: ClosedHours, cache: Cache) => T,
) {
  useEffect(() => {
    if (!source || !target || !closed) return;
    const cache: Cache = makeMutable<ChartHistory<
      LiveChartPoint | CandlePoint
    > | null>(null);
    const mapper = startMapper(
      () => {
        "worklet";
        publish(target, convert(source.get(), closed, cache));
      },
      [source],
      [target as SharedValue<unknown>],
    );
    return () => stopMapper(mapper);
  }, [source, target, closed, convert]);
}

// Separate from the history (-1…) and price-range (-1,000,000…) listener IDs.
let nextViewEndListenerId = -2_000_000;

/**
 * Tie the app's `viewport.end` to its chart-time twin, both ways: the app and the
 * gestures each write their own. Listeners run inside the write, so neither side
 * is ever a frame behind.
 */
function useViewEndLink(
  end: SharedValue<number | null> | undefined,
  chartEnd: SharedValue<number | null> | undefined,
  closed: ClosedHours | null,
) {
  const [listenerId] = useState(() => nextViewEndListenerId--);
  useEffect(() => {
    if (!end || !chartEnd || !closed) return;
    const copying = makeMutable(false);
    scheduleOnUI(() => {
      "worklet";
      const pull = () => {
        "worklet";
        if (copying.get()) return;
        copying.set(true);
        chartEnd.set(convertViewEnd(end.get(), closed));
        copying.set(false);
      };
      end.addListener(listenerId, pull);
      chartEnd.addListener(listenerId, () => {
        "worklet";
        if (copying.get()) return;
        copying.set(true);
        const time = chartEnd.get();
        end.set(time === null ? null : toRealTime(closed, time));
        copying.set(false);
      });
      pull();
    });
    return () =>
      scheduleOnUI(() => {
        "worklet";
        end.removeListener(listenerId);
        chartEnd.removeListener(listenerId);
      });
  }, [end, chartEnd, closed, listenerId]);
}

function toChartReferenceLine(
  closed: ClosedHours,
  line: ReferenceLine,
): ReferenceLine {
  const form = referenceLineForm(line);
  if (form === "series") {
    return { ...line, series: convertPoints(line.series!, closed, null) };
  }
  // A band that is closed all the way through keeps its slot in the list, so the
  // indexes the app gets back still match, but draws nothing.
  if (form === "time-band") return toChartSpan(closed, line) ?? { id: line.id };
  return line;
}

/** Gaps in chart time. One that is all closed hours is no gap on this axis. */
function toChartGaps<
  T extends LiveChartProps["lineGaps"] | LiveChartProps["candleGaps"],
>(closed: ClosedHours, prop: T): T {
  const convert = (gaps: ChartGap[]) =>
    gaps.flatMap((gap) => toChartSpan(closed, gap) ?? []);
  if (!prop) return prop;
  return (
    Array.isArray(prop)
      ? convert(prop)
      : { ...prop, gaps: convert(prop.gaps) }
  ) as T;
}

/** A worklet formatter for chart times. */
function chartTimeFormatter(
  closed: ClosedHours,
  formatTime: (time: number) => string,
) {
  return (time: number) => {
    "worklet";
    return formatTime(toRealTime(closed, time));
  };
}

/** `renderTooltip` with the shared values it reads back in real time. */
function RealTimeTooltip({
  render,
  ctx,
  closed,
  gaps,
}: {
  render: NonNullable<LiveChartProps["renderTooltip"]>;
  ctx: TooltipRenderProps;
  closed: ClosedHours;
  gaps: ChartGap[];
}) {
  // One by one: capturing `ctx` would subscribe each to all of its values.
  const { time, candle, gap, markers } = ctx;
  const realTime = useDerivedValue(() => toRealTime(closed, time.get()));
  const realCandle = useDerivedValue(() => toRealCandle(closed, candle.get()));
  const realGap = useDerivedValue(() => {
    const scrubbed = gap.get();
    return scrubbed && toRealGap(closed, gaps, scrubbed);
  });
  const realMarkers = useDerivedValue(() => markers.get().map(toRealMarker));
  return render({
    ...ctx,
    time: realTime,
    candle: realCandle,
    gap: realGap,
    markers: realMarkers,
  });
}

/** `renderOverlay` with a scale and projections in real time. */
function RealTimeOverlay({
  render,
  ctx,
  closed,
}: {
  render: NonNullable<LiveChartProps["renderOverlay"]>;
  ctx: ChartOverlayContext;
  closed: ClosedHours;
}) {
  const chartScale = ctx.scale;
  const scale = useDerivedValue(() => {
    const snapshot = chartScale.get();
    return { ...snapshot, now: toRealTime(closed, snapshot.now) };
  });
  const projections = useMemo(
    () => ({
      timeToX: (time: number, realScale: ChartScale) => {
        "worklet";
        return timeToX(toChartTime(closed, time), {
          ...realScale,
          now: toChartTime(closed, realScale.now),
        });
      },
      xToTime: (x: number, realScale: ChartScale) => {
        "worklet";
        return toRealTime(
          closed,
          xToTime(x, { ...realScale, now: toChartTime(closed, realScale.now) }),
        );
      },
    }),
    [closed],
  );
  return render({ ...ctx, scale, ...projections });
}

/** Props that speak chart time, for the chart itself. */
export type ChartTimeProps = Omit<LiveChartProps, "closedHours"> & {
  closedHours: ClosedHours | null;
  /** The app's formatter, for a real time. `formatTime` takes a chart time. */
  formatRealTime: (time: number) => string;
};

export function useClosedHours(props: LiveChartProps): ChartTimeProps {
  const {
    closedHours: spans,
    candleGaps,
    formatTime = defaultFormatTime,
    lineGaps,
    mode,
    onMarkerPress,
    onScrub,
    onScrubAction,
    onScrubCandleChange,
    onVisibleRangeChange,
    referenceLines,
    renderMarker,
    renderOverlay,
    renderTooltip,
    scrub,
    segments,
    threshold,
    viewport,
  } = props;
  // Keyed by content, so an array literal in the app's render changes nothing.
  const key = spans ? JSON.stringify(normalizeClosedHours(spans)) : "null";
  const closed = useMemo<ClosedHours | null>(() => JSON.parse(key), [key]);
  const enabled = closed !== null;

  // Shared values can't be read in a later render: turned on later, the feeds
  // start empty and their mappers fill them before anything reads them.
  const [mounted] = useState(() => (closed ? makeFeeds(props, closed) : null));
  const added = useMemo(
    () => (enabled && !mounted ? makeFeeds() : null),
    [enabled, mounted],
  );
  const feeds = enabled ? (mounted ?? added) : null;
  const viewportCfg = viewport || undefined;
  useFeed(props.data, feeds?.data, closed, convertPoints);
  useFeed(props.candles, feeds?.candles, closed, convertCandles);
  useFeed(props.liveCandle, feeds?.liveCandle, closed, convertLiveCandle);
  useFeed(props.markers, feeds?.markers, closed, convertMarkers);
  useFeed(threshold?.series, feeds?.threshold, closed, convertPoints);
  useViewEndLink(viewportCfg?.end, feeds?.viewEnd, closed);

  // Each prop on its own, so an unchanged one keeps its identity and with it the
  // chart's own memos.
  const chartViewport = useMemo(
    () =>
      viewportCfg && feeds ? { ...viewportCfg, end: feeds.viewEnd } : undefined,
    [viewportCfg, feeds],
  );
  const chartThreshold = useMemo(() => {
    if (!closed || !feeds || !threshold) return threshold;
    const { series, value } = threshold;
    return {
      ...threshold,
      series: series && feeds.threshold,
      value: Array.isArray(value) ? convertPoints(value, closed, null) : value,
    };
  }, [threshold, feeds, closed]);
  const chartReferenceLines = useMemo(
    () =>
      closed
        ? referenceLines?.map((line) => toChartReferenceLine(closed, line))
        : referenceLines,
    [referenceLines, closed],
  );
  const chartSegments = useMemo(
    () =>
      closed
        ? segments?.flatMap((segment) => toChartSpan(closed, segment) ?? [])
        : segments,
    [segments, closed],
  );
  const chartLineGaps = useMemo(
    () => (closed ? toChartGaps(closed, lineGaps) : lineGaps),
    [lineGaps, closed],
  );
  const chartCandleGaps = useMemo(
    () => (closed ? toChartGaps(closed, candleGaps) : candleGaps),
    [candleGaps, closed],
  );
  const chartFormatTime = useMemo(
    () => (closed ? chartTimeFormatter(closed, formatTime) : formatTime),
    [formatTime, closed],
  );
  const chartScrub = useMemo(() => {
    if (!closed || typeof scrub !== "object") return scrub;
    const { formatTime: format, freeCrosshair } = scrub;
    const pillFormat =
      typeof freeCrosshair === "object" ? freeCrosshair?.formatTime : undefined;
    if (!format && !pillFormat) return scrub;
    return {
      ...scrub,
      formatTime: format && chartTimeFormatter(closed, format),
      freeCrosshair: pillFormat
        ? { formatTime: chartTimeFormatter(closed, pillFormat) }
        : freeCrosshair,
    };
  }, [scrub, closed]);
  const gapsProp = mode === "candle" ? candleGaps : lineGaps;
  const appGaps = Array.isArray(gapsProp) ? gapsProp : gapsProp?.gaps;
  const renderers = useMemo(() => {
    if (!closed) return null;
    return {
      renderMarker:
        renderMarker &&
        ((marker, ctx) => renderMarker(toRealMarker(marker), ctx)),
      renderTooltip:
        renderTooltip &&
        ((ctx) => (
          <RealTimeTooltip
            render={renderTooltip}
            ctx={ctx}
            closed={closed}
            gaps={appGaps ?? []}
          />
        )),
      renderOverlay:
        renderOverlay &&
        ((ctx) => (
          <RealTimeOverlay render={renderOverlay} ctx={ctx} closed={closed} />
        )),
    } satisfies Partial<LiveChartProps>;
  }, [closed, appGaps, renderMarker, renderOverlay, renderTooltip]);
  const callbacks = useMemo(() => {
    if (!closed) return null;
    return {
      onScrub:
        onScrub &&
        ((point) =>
          onScrub(
            point && {
              ...point,
              time: toRealTime(closed, point.time),
              candle: toRealCandle(closed, point.candle),
              gap: point.gap && toRealGap(closed, appGaps ?? [], point.gap),
              ...(point.markers && {
                markers: point.markers.map(toRealMarker),
              }),
            },
          )),
      onScrubCandleChange:
        onScrubCandleChange &&
        ((candle) => onScrubCandleChange(toRealCandle(closed, candle))),
      onScrubAction:
        onScrubAction &&
        ((point) =>
          onScrubAction({
            ...point,
            time: toRealTime(closed, point.time),
            candle: toRealCandle(closed, point.candle),
          })),
      onMarkerPress:
        onMarkerPress &&
        ((event) =>
          onMarkerPress(
            event && {
              ...event,
              marker: toRealMarker(event.marker),
              ...(event.members && {
                members: event.members.map(toRealMarker),
              }),
            },
          )),
      onVisibleRangeChange:
        onVisibleRangeChange &&
        ((range) =>
          onVisibleRangeChange({
            ...range,
            startSec: toRealTime(closed, range.startSec),
            endSec: toRealTime(closed, range.endSec),
          })),
    } satisfies Partial<LiveChartProps>;
  }, [
    closed,
    appGaps,
    onMarkerPress,
    onScrub,
    onScrubAction,
    onScrubCandleChange,
    onVisibleRangeChange,
  ]);

  if (!closed || !feeds) {
    return { ...props, closedHours: null, formatRealTime: formatTime };
  }
  return {
    ...props,
    ...renderers,
    ...callbacks,
    closedHours: closed,
    formatRealTime: formatTime,
    data: feeds.data,
    candles: props.candles && feeds.candles,
    liveCandle: props.liveCandle && feeds.liveCandle,
    markers: props.markers && feeds.markers,
    viewport: chartViewport,
    threshold: chartThreshold,
    referenceLines: chartReferenceLines,
    segments: chartSegments,
    lineGaps: chartLineGaps,
    candleGaps: chartCandleGaps,
    formatTime: chartFormatTime,
    scrub: chartScrub,
  };
}

/**
 * New closed hours move chart time. Carry the times the chart is holding over to
 * the same real times, so a parked window, a paused clock and a latched
 * crosshair stay where they are. `null` and negative values mean "not held".
 */
export function useKeepRealTimes(
  closed: ClosedHours | null,
  held: (SharedValue<number> | SharedValue<number | null>)[],
) {
  const last = useRef(closed);
  useEffect(() => {
    const previous = last.current;
    if (previous === closed) return;
    last.current = closed;
    scheduleOnUI(() => {
      "worklet";
      for (const value of held) {
        const time = value.get();
        if (time === null || time < 0) continue;
        value.set(toChartTime(closed, toRealTime(previous, time)));
      }
    });
  }, [closed, held]);
}
