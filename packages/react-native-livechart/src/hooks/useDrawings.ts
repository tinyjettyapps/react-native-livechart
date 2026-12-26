import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Gesture } from "react-native-gesture-handler";
import { useSharedValue, type SharedValue } from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import type { ChartEngineLayout } from "../core/useLiveChartEngine";
import type { ChartPadding } from "../draw/line";
import type { ClosedHours } from "../math/closedHours";
import {
  draggedEnds,
  drawingTapTarget,
  drawingView,
  grabDrawing,
  isTooShort,
  NO_DRAWING,
  snapHeldEnd,
  type DrawingDrag,
  type DrawingGrab,
  type DrawingView,
  type SnapSource,
  type TouchableDrawing,
} from "../math/drawings";
import { resolveDragIntent } from "../math/referenceDrag";
import type { Drawing, LiveChartPoint } from "../types";
import { useLatestCallback } from "./useLatestCallback";

/** Travel (px) past which a held drawing starts moving. */
const DRAG_ACTIVATE_PX = 4;
/** The same for one that can be pressed: a finger moves a little during a tap. No more
 *  than the travel that starts a scroll, which waits until the touch can't be a tap. */
const TAP_SLOP_PX = 6;
const TAP_MAX_MS = 250;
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

/** Where the held end jumps to. Looks up prices only for a drawing that snaps. */
function findSnap(
  grab: DrawingGrab,
  snapped: LiveChartPoint | null,
  scale: DrawingScale,
  snapSources: () => SnapSource[],
): LiveChartPoint | null {
  "worklet";
  const view = grab.snap ? readDrawingView(scale) : null;
  return view && snapHeldEnd(grab, snapped, snapSources(), view);
}

/** Take a drawing off the finger. One already dropped stays until the app has answered. */
function letGo(
  grab: SharedValue<DrawingGrab | null>,
  drag: SharedValue<DrawingDrag | null>,
  id: string,
) {
  "worklet";
  if (grab.get()?.id === id) grab.set(null);
  const current = drag.get();
  if (current?.id === id && !current.dropped) drag.set(null);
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

/** What a drawing hears of the user's touches. Must keep its identity between renders. */
export interface DrawingListener {
  change: (drawing: Drawing) => void;
  press: () => void;
  deselect: () => void;
}

/**
 * The drawings among a chart's children, and the pan that moves them. Only those that
 * can be touched register. Until one does the pan fails on every touch, and `hitTest` finds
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
  snapSources: () => SnapSource[],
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

  const drawings = useSharedValue<TouchableDrawing[]>([]);
  // The drawing under a finger, from touch-down until it lifts.
  const grab = useSharedValue<DrawingGrab | null>(null);
  // The same once it moves. The drawings read this one, so a tap redraws nothing.
  const drag = useSharedValue<DrawingDrag | null>(null);
  const drops = useSharedValue(0);

  const listeners = useRef(new Map<string, DrawingListener & Pick<TouchableDrawing, "canDrag">>());
  const [isEditable, setIsEditable] = useState(false);
  const updateEditable = useCallback(
    () => setIsEditable([...listeners.current.values()].some(({ canDrag }) => canDrag)),
    [],
  );
  const setDrawing = useCallback(
    (drawing: TouchableDrawing, listener: DrawingListener) => {
      const { id, canDrag } = drawing;
      listeners.current.set(id, { ...listener, canDrag });
      updateEditable();
      if (!canDrag) scheduleOnUI(letGo, grab, drag, id);
      drawings.modify((all) => {
        "worklet";
        const index = all.findIndex((other) => other.id === id);
        if (index < 0) all.push(drawing);
        else all[index] = drawing;
        return all;
      });
    },
    [drawings, grab, drag, updateEditable],
  );
  const removeDrawing = useCallback(
    (id: string) => {
      if (!listeners.current.delete(id)) return;
      updateEditable();
      scheduleOnUI(letGo, grab, drag, id);
      scheduleOnUI(() => {
        "worklet";
        drawings.set(drawings.get().filter((drawing) => drawing.id !== id));
      });
    },
    [drawings, grab, drag, updateEditable],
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
    listeners.current.get(id)?.change(drawing);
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
        const start = held?.isNew ? findSnap(held, null, scale, snapSources) : null;
        if (held && start) held.ends = { from: start, to: start };
        grab.set(held);
        if (!held) manager.fail();
      })
      .onTouchesMove((event, manager) => {
        "worklet";
        const held = grab.get();
        const touch = event.allTouches[0];
        if (!held || !touch) return;
        const { x, y } = held.finger;
        const slop = held.canPress ? TAP_SLOP_PX : DRAG_ACTIVATE_PX;
        if (resolveDragIntent(touch.x - x, touch.y - y, slop) === "activate") {
          manager.activate();
        }
      })
      .onStart(({ x, y }) => {
        "worklet";
        const held = grab.get();
        if (!held) return;
        const moved = { ...held, finger: { x, y } };
        const snapped = findSnap(moved, null, scale, snapSources);
        drag.set({ ...moved, snapped, dropped: null, drop: 0 });
      })
      .onUpdate(({ x, y }) => {
        "worklet";
        const current = drag.get();
        if (!grab.get() || !current || current.dropped) return;
        if (current.finger.x === x && current.finger.y === y) return;
        const moved = { ...current, finger: { x, y } };
        const last = current.snapped;
        moved.snapped = findSnap(moved, last, scale, snapSources);
        // An end that stays on its price is not drawn again.
        const isSame = last?.time === moved.snapped?.time && last?.value === moved.snapped?.value;
        if (last && isSame) current.finger = moved.finger;
        else drag.set(moved);
      })
      .onFinalize(() => {
        "worklet";
        const held = grab.get();
        const current = drag.get();
        grab.set(null);
        if (!held || !current || current.dropped) return;
        const view = readDrawingView(scale);
        const dropped = view && draggedEnds(current, view);
        if (!dropped || isTooShort(current, held.finger, dropped, view)) {
          drag.set(null);
          return;
        }
        const drop = drops.get() + 1;
        drops.set(drop);
        drag.set({ ...current, dropped, drop });
        scheduleOnRN(emitChange, current.id, dropped, drop);
      });
  }, [hasChildren, drawings, grab, drag, drops, scale, snapSources, emitChange]);

  const tapTarget = useCallback(
    (x: number, y: number): string | null => {
      "worklet";
      const all = drawings.get();
      const view = all.length > 0 ? readDrawingView(scale) : null;
      return view && drawingTapTarget(all, { x, y }, view);
    },
    [drawings, scale],
  );
  const emitTap = useCallback((id: string) => {
    if (id !== NO_DRAWING) listeners.current.get(id)?.press();
    else for (const { deselect } of [...listeners.current.values()]) deselect();
  }, []);

  const layer = useMemo(
    () => ({ scale, drag, setDrawing, removeDrawing, settle }),
    [scale, drag, setDrawing, removeDrawing, settle],
  );
  return { gesture, isEditable, hitTest, grab, tapTarget, emitTap, layer };
}

/**
 * The tap that picks a drawing, or tells a selected one that nothing was picked. Mounted as
 * long as the pan of {@link useDrawings}, for the same reason, and fails at once on a touch
 * that is not for a drawing. Compose it behind that pan and ahead of the chart's other
 * gestures with `Gesture.Exclusive`, so that one tap does one thing. `deferHit` names what is
 * drawn on top and has a tap of its own.
 */
export function useDrawingTap(
  hasChildren: boolean,
  { tapTarget, emitTap }: Pick<ReturnType<typeof useDrawings>, "tapTarget" | "emitTap">,
  deferHit: (x: number, y: number) => boolean,
) {
  const target = useSharedValue<string | null>(null);
  return useMemo(() => {
    if (!hasChildren) return null;
    return Gesture.Tap()
      .maxDistance(TAP_SLOP_PX)
      .maxDuration(TAP_MAX_MS)
      .onTouchesDown(({ allTouches: [touch], numberOfTouches }, manager) => {
        "worklet";
        const hit = numberOfTouches === 1 && touch ? tapTarget(touch.x, touch.y) : null;
        const isTaken = hit !== null && deferHit(touch.x, touch.y);
        target.set(isTaken ? null : hit);
        if (target.get() === null) manager.fail();
      })
      .onEnd((_, success) => {
        "worklet";
        const hit = target.get();
        if (success && hit !== null) scheduleOnRN(emitTap, hit);
      });
  }, [hasChildren, tapTarget, emitTap, deferHit, target]);
}

export type DrawingLayerState = ReturnType<typeof useDrawings>["layer"];
