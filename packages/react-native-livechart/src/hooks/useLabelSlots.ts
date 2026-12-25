import { useEffect, useState } from "react";
import {
  makeMutable,
  startMapper,
  stopMapper,
  type SharedValue,
} from "react-native-reanimated";

/** A label as an axis computes it, in canvas pixels. */
export interface LabelEntry {
  x: number;
  y: number;
  label: string;
  alpha: number;
}

/** The animated props of one pre-allocated label. */
export interface LabelSlot {
  x: SharedValue<number>;
  y: SharedValue<number>;
  text: SharedValue<string>;
  opacity: SharedValue<number>;
}

/** Off-screen position of a slot with no label. */
const HIDDEN = -200;

function makeLabelSlots(count: number, entries: LabelEntry[]): LabelSlot[] {
  return Array.from({ length: count }, (_, i) => {
    const entry: LabelEntry | undefined = entries[i];
    return {
      x: makeMutable(entry?.x ?? HIDDEN),
      y: makeMutable(entry?.y ?? HIDDEN),
      text: makeMutable(entry?.label ?? " "),
      opacity: makeMutable(entry?.alpha ?? 0),
    };
  });
}

/**
 * Copy `entries` into the pool. A field that kept its value notifies nobody, and
 * the first already-hidden slot past the entries ends the pass: every slot after
 * it is hidden too.
 */
export function writeLabelSlots(entries: LabelEntry[], slots: LabelSlot[]) {
  "worklet";
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (i < entries.length) {
      const entry = entries[i];
      slot.x.set(entry.x);
      slot.y.set(entry.y);
      slot.text.set(entry.label);
      slot.opacity.set(entry.alpha);
    } else {
      if (slot.x.get() === HIDDEN) return;
      slot.x.set(HIDDEN);
      slot.y.set(HIDDEN);
      slot.text.set(" ");
      slot.opacity.set(0);
    }
  }
}

/**
 * Pool of `count` label slots fed by one mapper. A `useDerivedValue` per prop
 * costs four mapper runs per slot, used or empty, each time an axis moves: 100
 * per frame for a chart with both axes. The slots are declared as the mapper's
 * outputs, so the canvas still draws after them in the same pass.
 *
 * The pool only grows. Slots added later start hidden and fill on the next pass.
 */
export function useLabelSlots(
  entries: SharedValue<LabelEntry[]>,
  count: number,
): LabelSlot[] {
  const [slots, setSlots] = useState(() =>
    makeLabelSlots(count, entries.get()),
  );
  if (count > slots.length) {
    setSlots([...slots, ...makeLabelSlots(count - slots.length, [])]);
  }
  useEffect(() => {
    const mapperId = startMapper(
      () => {
        "worklet";
        writeLabelSlots(entries.get(), slots);
      },
      [entries],
      slots.flatMap((slot) => [slot.x, slot.y, slot.text, slot.opacity]) as SharedValue[],
    );
    return () => stopMapper(mapperId);
  }, [entries, slots]);
  return slots;
}
