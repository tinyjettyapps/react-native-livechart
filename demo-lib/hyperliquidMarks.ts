import { File, Paths } from "expo-file-system";
import { useCallback, useState } from "react";
import { Platform } from "react-native";
import type { Drawing } from "react-native-livechart";

export type MarkTool = "trend" | "level" | "fibonacci" | "alert";
/** A price for a level or an alert, two ends for the others. */
export type MarkPlace = { price?: number; ends?: Drawing };
/** What the user put on the chart of a coin. */
export interface Mark extends MarkPlace {
  /** No two marks have the same, whatever their coin: a late callback never finds another coin's. */
  id: string;
  tool: MarkTool;
}

const NAME = "hyperliquid-marks.json";
// Reading and writing finish before anything else runs, so no coin can change in between.
const readText = () => {
  if (Platform.OS === "web") return localStorage.getItem(NAME);
  const file = new File(Paths.document, NAME);
  return file.exists ? file.textSync() : null;
};
const writeText = (text: string) => {
  if (Platform.OS === "web") localStorage.setItem(NAME, text);
  else new File(Paths.document, NAME).write(text);
};

/** By coin. Outlives the screen. */
let saved: Record<string, Mark[]> | undefined;

function load() {
  if (saved) return saved;
  try {
    saved = JSON.parse(readText() ?? "{}") as Record<string, Mark[]>;
  } catch {
    saved = {};
  }
  return saved;
}

function save(coin: string, change: (marks: Mark[]) => Mark[]) {
  const all = load();
  saved = { ...all, [coin]: change(all[coin] ?? []) };
  try {
    writeText(JSON.stringify(saved));
  } catch {
    // No room, for example. They last until the app closes.
  }
  return saved;
}

let lastId = 0;
export function newMarkId() {
  lastId = Math.max(Date.now(), lastId + 1);
  return String(lastId);
}

const NONE: Mark[] = [];

/** The drawings and alerts of one coin, saved on the phone. */
export function useHyperliquidMarks(coin: string) {
  const [all, setAll] = useState(load);
  // Bound to its coin, so an answer that comes after a switch still lands where it belongs.
  const change = useCallback(
    (edit: (marks: Mark[]) => Mark[]) => setAll(save(coin, edit)),
    [coin],
  );
  return [all[coin] ?? NONE, change] as const;
}
