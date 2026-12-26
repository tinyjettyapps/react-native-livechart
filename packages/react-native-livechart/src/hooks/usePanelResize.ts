import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { Gesture } from "react-native-gesture-handler";
import { useSharedValue, type SharedValue } from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import type { ChartPadding } from "../draw/line";
import { resolveDragIntent } from "../math/referenceDrag";
import { indicatorPanelEdge, type IndicatorPanelArea } from "./useIndicatorPanels";
import { useLatestCallback } from "./useLatestCallback";

/** How far (px) from a panel's edge a finger can grab it. */
const GRAB_REACH = 10;
/** Travel (px) that turns a touch on an edge into a drag. */
const DRAG_START = 4;
const MIN_PANEL_HEIGHT = 32;
const MIN_PLOT_HEIGHT = 80;

/** The height a panel would get if the finger let go now. */
export interface PanelDrag {
  id: string;
  height: number;
}

/** A panel's height after making it `by` px taller, which the price plot gives up. */
export function resizedPanelHeight(height: number, by: number, plotHeight: number): number {
  "worklet";
  const most = Math.floor(height + Math.max(0, plotHeight - MIN_PLOT_HEIGHT));
  return Math.min(most, Math.max(MIN_PANEL_HEIGHT, Math.round(height + by)));
}

/**
 * Drags the edge between a `resizable` panel and the price plot. The panel's size is
 * part of the chart's layout, which takes a render, so it changes on release. Until
 * then only `drag` moves.
 */
export function usePanelResize({
  hasChildren,
  areas,
  padding,
  canvasWidth,
  canvasHeight,
  resizePanel,
  deferHit,
}: {
  /**
   * Whether the chart can have panels at all. They register after the chart mounted,
   * and adding a gesture then would reattach the others and cancel their touches. So
   * it is there from the start, and fails on every touch until a panel is `resizable`.
   * Not with `enabled`: on web a gesture that starts disabled blocks those behind it.
   */
  hasChildren: boolean;
  areas: IndicatorPanelArea[];
  /** Already includes the panels. */
  padding: ChartPadding;
  canvasWidth: SharedValue<number>;
  canvasHeight: SharedValue<number>;
  resizePanel: (id: string, height: number) => void;
  /** Touches that belong to something else on the plot. */
  deferHit?: (x: number, y: number) => boolean;
}) {
  /** The panel whose edge is under the finger, from touch-down on. */
  const grabbed = useSharedValue<string | null>(null);
  const start = useSharedValue({ x: 0, y: 0 });
  const drag = useSharedValue<PanelDrag | null>(null);
  const isResizable = areas.some(({ resizable }) => resizable);

  const [releases, setReleases] = useState(0);
  const release = useLatestCallback((id: string, height: number) => {
    setReleases((count) => count + 1);
    resizePanel(id, height);
    areas.find((panel) => panel.id === id)?.onResize(height);
  });
  // The divider stays where it was let go until the panel has its new size. That
  // reaches the UI thread in passive effects, so clearing it earlier would flicker.
  // By then the finger can be back, and that drag is not over.
  useEffect(() => {
    if (releases === 0) return;
    scheduleOnUI(() => {
      "worklet";
      if (grabbed.get() === null) drag.set(null);
    });
  }, [drag, grabbed, releases]);
  // Its edge is gone from under the finger.
  useLayoutEffect(() => {
    if (!isResizable) return;
    return () => {
      grabbed.set(null);
      drag.set(null);
    };
  }, [isResizable, grabbed, drag]);

  const { left, right, top, bottom } = padding;
  const gesture = useMemo(() => {
    if (!hasChildren) return null;
    const panels = areas
      .filter(({ resizable }) => resizable)
      .map(({ id, position, height, offset }) => ({ id, position, height, offset }));

    const follow = ({ y }: { y: number }) => {
      "worklet";
      const panel = panels.find(({ id }) => id === grabbed.get());
      if (!panel) return;
      const { id, position } = panel;
      const down = y - start.get().y;
      const height = resizedPanelHeight(
        panel.height, position === "top" ? down : -down, canvasHeight.get() - top - bottom,
      );
      const last = drag.get();
      if (last?.id !== id || last.height !== height) drag.set({ id, height });
    };

    return Gesture.Pan()
      .maxPointers(1)
      .manualActivation(true)
      .onTouchesDown(({ allTouches, numberOfTouches }, manager) => {
        "worklet";
        const { x, y } = allTouches[0];
        let hit: string | null = null;
        if (
          numberOfTouches === 1 && x >= left && x <= canvasWidth.get() - right && !deferHit?.(x, y)
        ) {
          let reach = GRAB_REACH;
          for (const panel of panels) {
            const distance = Math.abs(indicatorPanelEdge(panel, canvasHeight.get()) - y);
            if (distance > reach) continue;
            reach = distance;
            hit = panel.id;
          }
        }
        grabbed.set(hit);
        if (hit === null) manager.fail();
        else start.set({ x, y });
      })
      .onTouchesMove(({ allTouches }, manager) => {
        "worklet";
        if (grabbed.get() === null) return;
        const { x, y } = allTouches[0];
        const from = start.get();
        if (resolveDragIntent(x - from.x, y - from.y, DRAG_START) === "activate") manager.activate();
      })
      .onStart(follow)
      .onUpdate(follow)
      .onEnd((_event, success) => {
        "worklet";
        const last = drag.get();
        if (success && last) scheduleOnRN(release, last.id, last.height);
      })
      .onFinalize((_event, success) => {
        "worklet";
        grabbed.set(null);
        if (!success) drag.set(null);
      });
  }, [
    hasChildren, areas, left, right, top, bottom, canvasWidth, canvasHeight, deferHit, grabbed, start, drag,
    release,
  ]);

  return { gesture, grabbed, drag: isResizable ? drag : null };
}
