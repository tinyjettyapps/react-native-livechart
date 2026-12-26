import { spawnSync } from "child_process";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const SCRIPT = join(__dirname, "../../scripts/check-worklets.mjs");

/** Runs the check on some source text. */
function check(source: string) {
  const folder = mkdtempSync(join(tmpdir(), "check-worklets-"));
  try {
    const file = join(folder, "example.tsx");
    writeFileSync(file, source);
    return spawnSync(process.execPath, [SCRIPT, file], { encoding: "utf8" });
  } finally {
    rmSync(folder, { recursive: true });
  }
}

test("finds what crashes only on a phone", () => {
  const { status, stderr } = check(`
import { useDerivedValue } from "react-native-reanimated";
const NONE = [];
export function count(rows = NONE) { "worklet"; return rows.length; }
function half(n) { return n / 2; }
export function useHalf({ list }) { return useDerivedValue(() => half(list.get())); }
export function usePrices({ list }) { return useDerivedValue(() => list.get().map((item) => item.price)); }
function each(items, call) { "worklet"; for (const item of items) call(item); }
export function useTotal({ list }) { return useDerivedValue(() => each(list.get(), (item) => item.price)); }
`);
  expect(status).toBe(1);
  expect(stderr).toMatch(/count uses NONE as a default argument/);
  expect(stderr).toMatch(/calls half, which is not a worklet/);
  expect(stderr).toMatch(/calls _temp, which is not a worklet/);
  expect(stderr).toMatch(/calls _temp2, which is not a worklet/);
  expect(stderr.trim().split("\n")).toHaveLength(4);
}, 60_000);

test("accepts worklets, literal defaults, loops and calls back to JS", () => {
  const { status, stdout, stderr } = check(`
import { useDerivedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
function prices(items = [], from = 0) { "worklet"; return items.map((item) => item.price + from); }
export function useSum({ list }) {
  const report = (n) => console.log(n);
  return useDerivedValue(() => {
    let sum = 0;
    for (const price of prices(list.get())) sum += price;
    scheduleOnRN(report, sum);
    return sum;
  });
}
`);
  expect(stderr).toBe("");
  expect(stdout).toMatch(/0 would crash/);
  expect(status).toBe(0);
}, 60_000);
