import { useLayoutEffect, useMemo } from "react";
import { Gesture } from "react-native-gesture-handler";
import { useSharedValue, type SharedValue } from "react-native-reanimated";
import { runOnJS } from "react-native-worklets";
import type { MarkerEngineLayout } from "../core/useLiveChartEngine";
import type { ChartPadding } from "../draw/line";
import { projectMarkers, type ProjectedMarker } from "../math/markers";
import { nearestMarkerIndex } from "../math/markers";
import {
  clusterMarkers,
  clusterMembers,
  type ResolvedMarkerCluster,
} from "../math/markerCluster";
import type {
  LiveChartPoint,
  Marker,
  MarkerPressEvent,
  SeriesConfig,
} from "../types";

import { useLatestCallback } from "./useLatestCallback";

const ANCHORED_CLUSTER: ResolvedMarkerCluster = {
  mode: "anchored",
  direction: "horizontal",
  overlap: 0.75,
  gap: 2,
  maxBeforeGroup: 5,
  maxVisible: Number.MAX_SAFE_INTEGER,
  groupBadge: "count",
  showGroupCount: false,
};

/**
 * Builds a tap gesture that hit-tests the markers and fires `onMarkerPress` (or
 * `null` on a miss).
 *
 * Markers are projected when a touch asks, not every frame. The touch then sees
 * the same markers and viewport the overlay draws from, so an index can never
 * refer to an older list, and an idle chart does no marker work here. The
 * {@link clusterMarkers} pass runs too, so hits match stacked / collapsed glyphs.
 */
export function useMarkers(
  engine: MarkerEngineLayout,
  padding: ChartPadding,
  markers: SharedValue<Marker[]>,
  active: boolean,
  hitRadius: number,
  onMarkerPress?: (event: MarkerPressEvent | null) => void,
  seriesSV?: SharedValue<SeriesConfig[]>,
  lineData?: SharedValue<LiveChartPoint[]>,
  /** Single-series line is drawn linear (`line.curve === "linear"`) — anchor
   *  `lineData` markers on the straight chord rather than the spline. */
  lineLinear = false,
  /** Collision config; default `"anchored"` (no stacking). */
  cluster: ResolvedMarkerCluster = ANCHORED_CLUSTER,
): {
  tapGesture: ReturnType<typeof Gesture.Tap>;
  /** Worklet hit-test: true when (x, y) lands on a marker. */
  hitTest: (x: number, y: number) => boolean;
} {
  const emitPress = useLatestCallback((event: MarkerPressEvent | null) => {
    onMarkerPress?.(event);
  });

  // Layout options go through a SharedValue so a layout change does not replace
  // the gesture, which could be mid-touch.
  const options = useSharedValue({ active, hitRadius, padding, lineLinear, cluster });
  useLayoutEffect(() => {
    options.set({ active, hitRadius, padding, lineLinear, cluster });
  }, [options, active, hitRadius, padding, lineLinear, cluster]);
  const {
    canvasWidth,
    canvasHeight,
    timestamp,
    tipTime,
    displaySeriesValues,
    smoothRecordedTail,
    displayWindow,
    displayMin,
    displayMax,
    isLog,
  } = engine;

  const { tapGesture, hitTest } = useMemo(() => {
    /** Project and cluster the current markers. Empty while inactive. */
    const project = (): ProjectedMarker[] => {
      "worklet";
      const { active, padding, lineLinear, cluster } = options.get();
      const buf: ProjectedMarker[] = [];
      if (!active) return buf;
      const ms = markers.get();
      projectMarkers(ms, buf, {
        canvasWidth: canvasWidth.get(),
        canvasHeight: canvasHeight.get(),
        padTop: padding.top,
        padBottom: padding.bottom,
        padLeft: padding.left,
        padRight: padding.right,
        timestamp: timestamp.get(),
        tipTime: tipTime?.get(),
        displaySeriesValues: displaySeriesValues?.get(),
        smoothRecordedTail: smoothRecordedTail?.get(),
        displayWindow: displayWindow.get(),
        displayMin: displayMin.get(),
        displayMax: displayMax.get(),
        isLog,
        series: seriesSV?.get(),
        lineData: lineData?.get(),
        lineLinear,
      });
      clusterMarkers(ms, buf, {
        config: cluster,
        minY: 0,
        maxY: canvasHeight.get(),
      });
      return buf;
    };

    const tapGesture = Gesture.Tap().onEnd((e) => {
      "worklet";
      const proj = project();
      const idx = nearestMarkerIndex(proj, e.x, e.y, options.get().hitRadius);
      if (idx < 0) {
        runOnJS(emitPress)(null);
        return;
      }
      const ms = markers.get();
      const p = proj[idx];
      const isGrouped = p.isGrouped;
      runOnJS(emitPress)({
        marker: ms[idx],
        point: { x: p.x, y: p.y },
        index: idx,
        isGrouped,
        // Collapsed cluster: surface the whole bucket so the consumer can list it.
        members: isGrouped ? clusterMembers(ms, proj, idx) : undefined,
      });
    });

    // Lets a coexisting gesture (e.g. the scrub-action tap) defer to a marker
    // under the finger instead of acting on it.
    const hitTest = (x: number, y: number) => {
      "worklet";
      return nearestMarkerIndex(project(), x, y, options.get().hitRadius) >= 0;
    };

    return { tapGesture, hitTest };
  }, [
    emitPress,
    options,
    markers,
    seriesSV,
    lineData,
    canvasWidth,
    canvasHeight,
    timestamp,
    tipTime,
    displaySeriesValues,
    smoothRecordedTail,
    displayWindow,
    displayMin,
    displayMax,
    isLog,
  ]);

  return { tapGesture, hitTest };
}
