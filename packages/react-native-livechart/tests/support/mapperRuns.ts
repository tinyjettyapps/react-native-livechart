import { startMapper, stopMapper } from "react-native-reanimated";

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

/** Mapper executions caused by `change`. */
export function mapperRunsDuring(change: () => void): number {
  const total = () => {
    let runs = 0;
    runsById.forEach((count) => (runs += count));
    return runs;
  };
  const before = total();
  change();
  return total() - before;
}
