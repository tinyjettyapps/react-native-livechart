import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Gesture } from "react-native-gesture-handler";
import { useSharedValue, type SharedValue } from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import type { ChartEngineLayout } from "../core/useLiveChartEngine";
import type { ChartPadding } from "../draw/line";
import type { ClosedHours } from "../math/closedHours";
import {
  draggedEnds,
  drawingView,
  grabDrawing,
  toScreen,
  type DrawingDrag,
  type DrawingGrab,
  type DrawingView,
  type EditableDrawing,
} from "../math/drawings";
import { resolveDragIntent } from "../math/referenceDrag";
import type { Drawing } from "../types";
import { useLatestCallback } from "./useLatestCallback";

/** Travel (px) past which a held drawing starts moving. */
const DRAG_ACTIVATE_PX = 4;
/** A new drawing shorter than this (px) was not meant as one. */
const MIN_LENGTH_PX = 10;
/** How long (ms) a dropped drawing waits for the app to pass back new ends. */
const ANSWER_MS = 100;

/** What placing a drawing on the canvas depends on. */
export interface DrawingScale
  extends Pick<
    ChartEngineLayout,
    "timestamp" | "displayWindow" | "displayMin" | "displayMax" | "canvasWidth" | "canvasHeight"
  > {
  padding: ChartPadding;
  isLog: boolean;
  closedHours: ClosedHours | null;
}

export function readDrawingView(scale: DrawingScale): DrawingView | null {
  "worklet";
  return drawingView(
    {
      timestamp: scale.timestamp.get(),
      displayWindow: scale.displayWindow.get(),
      displayMin: scale.displayMin.get(),
      displayMax: scale.displayMax.get(),
      canvasWidth: scale.canvasWidth.get(),
      canvasHeight: scale.canvasHeight.get(),
    },
    scale.padding,
    scale.isLog,
    scale.closedHours,
  );
}

/**
 * Stop showing a drawing where it was dropped. A later drop, or a move that is still
 * going on, stays: the app has not answered that one yet.
 */
function settleDrawing(drag: SharedValue<DrawingDrag | null>, id: string, drop: number) {
  "worklet";
  const current = drag.get();
  if (current?.id === id && current.dropped && current.drop === drop) drag.set(null);
}

/**
 * The drawings among a chart's children, and the pan that moves them. Only those with
 * `onChange` register. Until one does the pan fails on every touch, and `hitTest` finds
 * nothing. It is mounted all the same: drawings register after the chart mounted, and
 * adding a gesture then would detach the chart's others, along with any touch they are
 * handling. Don't turn it off with `enabled`: on web a gesture that starts disabled still
 * begins, and everything composed behind it waits forever.
 *
 * Like {@link useReferenceDrag}, the pan claims a touch that starts on a drawing and
 * fails at once on any other, so compose it ahead of the chart's gestures with
 * `Gesture.Exclusive`. That alone does not hold a scrub back: the crosshair needs `grab`.
 */
export function useDrawings(
  engine: ChartEngineLayout,
  { top, right, bottom, left }: ChartPadding,
  closedHours: ClosedHours | null,
  hasChildren: boolean,
) {
  const { timestamp, displayWindow, displayMin, displayMax, canvasWidth, canvasHeight } = engine;
  const isLog = engine.isLog ?? false;
  const scale = useMemo<DrawingScale>(
    () => ({
      timestamp, displayWindow, displayMin, displayMax, canvasWidth, canvasHeight,
      padding: { top, right, bottom, left },
      isLog,
      closedHours,
    }),
    [timestamp, displayWindow, displayMin, displayMax, canvasWidth, canvasHeight,
      top, right, bottom, left, isLog, closedHours],
  );

  const drawings = useSharedValue<EditableDrawing[]>([]);
  // The drawing under a finger, from touch-down until it lifts.
  const grab = useSharedValue<DrawingGrab | null>(null);
  // The same once it moves. The drawings read this one, so a tap redraws nothing.
  const drag = useSharedValue<DrawingDrag | null>(null);
  const drops = useSharedValue(0);

  const listeners = useRef(new Map<string, (drawing: Drawing) => void>());
  const [isEditable, setIsEditable] = useState(false);
  const setDrawing = useCallback(
    (drawing: EditableDrawing, onChange: (drawing: Drawing) => void) => {
      listeners.current.set(drawing.id, onChange);
      setIsEditable(true);
      drawings.modify((all) => {
        "worklet";
        const index = all.findIndex(({ id }) => id === drawing.id);
        if (index < 0) all.push(drawing);
        else all[index] = drawing;
        return all;
      });
    },
    [drawings],
  );
  const removeDrawing = useCallback(
    (id: string) => {
      if (!listeners.current.delete(id)) return;
      setIsEditable(listeners.current.size > 0);
      scheduleOnUI(() => {
        "worklet";
        drawings.set(drawings.get().filter((drawing) => drawing.id !== id));
        if (grab.get()?.id === id) grab.set(null);
        if (drag.get()?.id === id) drag.set(null);
      });
    },
    [drawings, grab, drag],
  );

  // The last drop the app was told about.
  const reported = useRef(0);
  const settle = useCallback(
    (id: string) => scheduleOnUI(settleDrawing, drag, id, reported.current),
    [drag],
  );
  const answerTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(answerTimer.current), []);
  const emitChange = useLatestCallback((id: string, drawing: Drawing, drop: number) => {
    reported.current = drop;
    listeners.current.get(id)?.(drawing);
    // New ends settle it at once (see `useDrawing`). An app that keeps the old ones
    // says nothing, so this is what brings the drawing back.
    clearTimeout(answerTimer.current);
    answerTimer.current = setTimeout(() => settle(id), ANSWER_MS);
  });

  const hitTest = useCallback(
    (x: number, y: number): boolean => {
      "worklet";
      if (grab.get()) return true;
      const all = drawings.get();
      const view = all.length > 0 ? readDrawingView(scale) : null;
      return view !== null && grabDrawing(all, { x, y }, view) !== null;
    },
    [drawings, grab, scale],
  );

  const gesture = useMemo(() => {
    if (!hasChildren) return null;
    return Gesture.Pan()
      .maxPointers(1)
      .manualActivation(true)
      .onTouchesDown((event, manager) => {
        "worklet";
        const touch = event.changedTouches[0];
        // A second finger leaves a moving drawing alone, and turns any other touch
        // into a pinch.
        if (event.numberOfTouches > 1 && grab.get() && drag.get()?.dropped === null) return;
        const view = readDrawingView(scale);
        const held =
          event.numberOfTouches === 1 && touch && view
            ? grabDrawing(drawings.get(), { x: touch.x, y: touch.y }, view)
            : null;
        grab.set(held);
        if (!held) manager.fail();
      })
      .onTouchesMove((event, manager) => {
        "worklet";
        const held = grab.get();
        const touch = event.allTouches[0];
        if (!held || !touch) return;
        const { x, y } = held.finger;
        if (resolveDragIntent(touch.x - x, touch.y - y, DRAG_ACTIVATE_PX) === "activate") {
          manager.activate();
        }
      })
      .onStart(({ x, y }) => {
        "worklet";
        const held = grab.get();
        if (held) drag.set({ ...held, finger: { x, y }, dropped: null, drop: 0 });
      })
      .onUpdate(({ x, y }) => {
        "worklet";
        const current = drag.get();
        if (!grab.get() || !current || current.dropped) return;
        if (current.finger.x !== x || current.finger.y !== y) drag.set({ ...current, finger: { x, y } });
      })
      .onFinalize(() => {
        "worklet";
        const held = grab.get();
        const current = drag.get();
        grab.set(null);
        if (!held || !current || current.dropped) return;
        const view = readDrawingView(scale);
        const dropped = view && draggedEnds(current, view);
        if (!dropped) {
          drag.set(null);
          return;
        }
        const from = toScreen(dropped.from, view);
        const to = toScreen(dropped.to, view);
        if (current.isNew && Math.hypot(to.x - from.x, to.y - from.y) < MIN_LENGTH_PX) {
          drag.set(null);
          return;
        }
        const drop = drops.get() + 1;
        drops.set(drop);
        drag.set({ ...current, dropped, drop });
        scheduleOnRN(emitChange, current.id, dropped, drop);
      });
  }, [hasChildren, drawings, grab, drag, drops, scale, emitChange]);

  const layer = useMemo(
    () => ({ scale, drag, setDrawing, removeDrawing, settle }),
    [scale, drag, setDrawing, removeDrawing, settle],
  );
  return { gesture, isEditable, hitTest, grab, layer };
}

export type DrawingLayerState = ReturnType<typeof useDrawings>["layer"];
