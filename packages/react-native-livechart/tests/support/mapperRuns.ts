import { makeMutable, startMapper, stopMapper } from "react-native-reanimated";

/**
 * Runs Reanimated's real mapper registry on Jest's single thread and counts
 * every mapper execution, so a test can assert what a frame recomputes. The
 * default Jest setup drops `scheduleOnUI`, so no mapper ever starts there.
 */
interface Registry {
  start: (id: number, worklet: () => void, inputs: unknown, outputs?: unknown) => void;
  stop: (id: number) => void;
}

const runsById = new Map<number, number>();

/** Call once per test file, before rendering. */
export function installMapperRegistry() {
  // The index re-exports this through a getter, so patch the implementation
  // (jest-setup.js does the same for executeOnUIRuntimeSync).
  const threads = require("react-native-worklets/lib/module/threads.native");
  threads.scheduleOnUI = (
    fn: (...args: unknown[]) => void,
    ...args: unknown[]
  ) => fn(...args);
  // Frame callbacks register but never fire: a test writes what a frame would.
  (globalThis as Record<string, unknown>)._frameCallbackRegistry = {
    registerFrameCallback: () => {},
    unregisterFrameCallback: () => {},
    manageStateFrameCallback: () => {},
  };
  // The clock `withTiming` starts from, which the UI runtime provides.
  (globalThis as Record<string, unknown>)._getAnimationTimestamp = () => performance.now();
  // Reanimated creates the registry lazily, with the first mapper.
  stopMapper(startMapper(() => {}));
  const registry = (globalThis as unknown as { __mapperRegistry: Registry })
    .__mapperRegistry;
  const { start, stop } = registry;
  registry.start = (id, worklet, inputs, outputs) => {
    runsById.set(id, 0);
    start(
      id,
      () => {
        runsById.set(id, (runsById.get(id) ?? 0) + 1);
        worklet();
      },
      inputs,
      outputs,
    );
  };
  registry.stop = (id) => {
    runsById.delete(id);
    stop(id);
  };
}

/** Mappers currently registered. */
export function mapperCount(): number {
  return runsById.size;
}

/**
 * Mappers that `change` makes run. Jest flushes after every write, so one can run
 * several times here; a device collects a frame's writes and runs it once.
 */
export function mapperRunsDuring(change: () => void): number {
  const before = new Map(runsById);
  change();
  let ran = 0;
  runsById.forEach((runs, id) => {
    if (runs !== before.get(id)) ran++;
  });
  return ran;
}

/**
 * Makes all of `change`'s writes and then runs the mappers once, as a device does
 * with what a frame wrote. What is still behind afterwards is drawn a frame late.
 */
export function inOneFrame(change: () => void) {
  // Writes made by a mapper wait for the next pass, and the newest mapper runs last.
  const go = makeMutable(false);
  const id = startMapper(() => {
    if (go.get()) change();
  }, [go]);
  go.set(true);
  stopMapper(id);
  runMapperPass(1);
}

/** Later frames with no writes: runs the mappers that asked for another one. */
export function runMapperPass(frames: number) {
  const run = (globalThis as unknown as { __mapperRun: () => void }).__mapperRun;
  for (let i = 0; i < frames; i++) run();
}
