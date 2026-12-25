import { makeMutable } from "react-native-reanimated";

import type { LiveChartPoint } from "../types";
import type { ChartEngineLayout, SingleEngineState } from "./useLiveChartEngine";

type IdleEngine = ChartEngineLayout & Pick<SingleEngineState, "data">;

let idle: IdleEngine | undefined;

function getIdleEngine(): IdleEngine {
  return (idle ??= {
    data: makeMutable<LiveChartPoint[]>([]),
    displayMin: makeMutable(0),
    displayMax: makeMutable(0),
    displayWindow: makeMutable(0),
    timeWindow: makeMutable(0),
    canvasWidth: makeMutable(0),
    canvasHeight: makeMutable(0),
    timestamp: makeMutable(0),
  });
}

/**
 * The engine a feature's worklets should read. Hooks can't be called
 * conditionally, so the worklets of an unused feature still register, and one that
 * captures the chart's engine reruns every frame to return "nothing". While
 * `needed` is false this returns one shared stand-in whose values are never
 * written, so they run once and stay quiet. Reanimated restarts a worklet whose
 * captured values change, so turning the feature on connects it.
 */
export function engineWhen<T extends ChartEngineLayout>(
  needed: boolean,
  engine: T,
): T | IdleEngine {
  return needed ? engine : getIdleEngine();
}
