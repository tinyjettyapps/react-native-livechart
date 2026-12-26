import { makeMutable } from "react-native-reanimated";

import { passFrameGate, SNAP_AFTER_STOP_MS } from "../src/core/frameGate";

let now = 5000;
beforeEach(() => jest.spyOn(Date, "now").mockImplementation(() => now));
afterEach(() => jest.restoreAllMocks());

function setup() {
  const gate = makeMutable(true);
  const stoppedAt = makeMutable<number | null>(null);
  const snap = makeMutable(false);
  return { gate, stoppedAt, snap, pass: () => passFrameGate(gate, stoppedAt, snap) };
}

it.each([
  ["eases after a short stop", SNAP_AFTER_STOP_MS - 1, false],
  ["jumps after a long one", SNAP_AFTER_STOP_MS, true],
])("%s", (_, ms, snaps) => {
  const { gate, stoppedAt, snap, pass } = setup();
  expect(pass()).toBe(true);
  gate.set(false);
  expect(pass()).toBe(false);
  now += ms;
  // Counts from the first stopped frame, not the latest.
  expect(pass()).toBe(false);
  gate.set(true);
  expect(pass()).toBe(true);
  expect(snap.get()).toBe(snaps);
  expect(stoppedAt.get()).toBeNull();
});

it("always passes without a gate", () => {
  const { stoppedAt, snap } = setup();
  expect(passFrameGate(undefined, stoppedAt, snap)).toBe(true);
});
