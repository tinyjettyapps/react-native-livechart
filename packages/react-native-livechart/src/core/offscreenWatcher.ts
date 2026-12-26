import { Dimensions } from "react-native";

/** How often the charts' positions are read. A chart scrolled into view waits no longer. */
export const OFFSCREEN_POLL_MS = 50;

/** The part of a View that is needed to find it on the screen. */
export interface Measurable {
  measureInWindow(callback: (x: number, y: number, width: number, height: number) => void): void;
}

interface Watched {
  target: () => Measurable | null;
  onChange: (isOnscreen: boolean) => void;
  isOnscreen: boolean;
}

/**
 * Whether a rectangle in window coordinates is at least partly in the window. A size
 * of zero or a missing number means the position is unknown: that counts as on
 * screen, because a chart that stops in plain sight is worse than one that runs unseen.
 */
export function isInWindow(
  x: number,
  y: number,
  width: number,
  height: number,
  window: { width: number; height: number },
): boolean {
  if (!(width > 0 && height > 0 && window.width > 0 && window.height > 0)) return true;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return true;
  return x < window.width && x + width > 0 && y < window.height && y + height > 0;
}

const watched = new Set<Watched>();
let timer: ReturnType<typeof setInterval> | undefined;

function check(entry: Watched): void {
  entry.target()?.measureInWindow((x, y, width, height) => {
    // Some platforms answer later, when the chart may be gone.
    if (!watched.has(entry)) return;
    const isOnscreen = isInWindow(x, y, width, height, Dimensions.get("window"));
    if (isOnscreen === entry.isOnscreen) return;
    entry.isOnscreen = isOnscreen;
    entry.onChange(isOnscreen);
  });
}

/**
 * Reports when a view leaves the window completely and when it comes back. It counts
 * as on screen until measured otherwise. All views share one timer, which runs only
 * while something is watched. Returns the function that stops watching.
 */
export function watchOffscreen(
  target: () => Measurable | null,
  onChange: (isOnscreen: boolean) => void,
): () => void {
  const entry: Watched = { target, onChange, isOnscreen: true };
  watched.add(entry);
  timer ??= setInterval(() => watched.forEach(check), OFFSCREEN_POLL_MS);
  check(entry);
  return () => {
    watched.delete(entry);
    if (watched.size > 0) return;
    clearInterval(timer);
    timer = undefined;
  };
}
