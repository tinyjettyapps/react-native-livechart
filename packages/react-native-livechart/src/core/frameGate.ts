import type { SharedValue } from "react-native-reanimated";

/** A chart that stood still this long jumps to the present; a shorter stop eases. */
export const SNAP_AFTER_STOP_MS = 1000;

/**
 * Whether an engine may draw this frame. Notes when its gate closes, and when it
 * opens again after a while asks for one frame that lands on the current prices:
 * easing in from old ones would show a move that never happened.
 */
export function passFrameGate(
  gate: SharedValue<boolean> | undefined,
  stoppedAt: SharedValue<number | null>,
  snap: SharedValue<boolean>,
): boolean {
  "worklet";
  const since = stoppedAt.get();
  if (gate?.get() === false) {
    if (since === null) stoppedAt.set(Date.now());
    return false;
  }
  if (since !== null) {
    stoppedAt.set(null);
    if (Date.now() - since >= SNAP_AFTER_STOP_MS) snap.set(true);
  }
  return true;
}
