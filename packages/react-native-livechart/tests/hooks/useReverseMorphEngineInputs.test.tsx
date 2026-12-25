import { renderHook } from "@testing-library/react-native";
import { useDerivedValue, useSharedValue } from "react-native-reanimated";

import { useSingleChartReverseMorphInputs } from "../../src/hooks/useReverseMorphEngineInputs";
import type { CandlePoint, LiveChartPoint } from "../../src/types";
import { installMapperRegistry } from "../support/mapperRuns";

beforeAll(installMapperRegistry);

const candle = (time: number): CandlePoint => ({ time, open: 1, high: 2, low: 0, close: 1 });

async function setup(isCandle: boolean) {
  const { result } = await renderHook(() => {
    const data = useSharedValue<LiveChartPoint[]>([{ time: 1, value: 1 }, { time: 2, value: 2 }]);
    const candles = useSharedValue([candle(1), candle(2)]);
    const liveCandle = useSharedValue<CandlePoint | null>(candle(3));
    const hasData = useSharedValue(true);
    const morphT = useSharedValue(1);
    const out = useSingleChartReverseMorphInputs({
      isCandle, data, candles, liveCandle, hasData, morphT,
    });
    // What a drawing worklet downstream last saw.
    const seen = {
      line: useDerivedValue(() => out.lineEngineData.get().length),
      candles: useDerivedValue(() => out.candlesEngine.get().length),
      close: useDerivedValue(() => out.liveEngine.get()?.close ?? null),
    };
    return { data, candles, liveCandle, hasData, morphT, seen };
  });
  return result.current;
}

describe("useSingleChartReverseMorphInputs", () => {
  it("passes on points added in place with modify()", async () => {
    const { data, seen } = await setup(false);
    data.modify((points) => {
      "worklet";
      points.push({ time: 3, value: 3 });
      return points;
    });
    expect(seen.line.get()).toBe(3);
  });

  it("passes on candles and a live candle edited in place", async () => {
    const { candles, liveCandle, seen } = await setup(true);
    candles.modify((list) => {
      "worklet";
      list.push(candle(4));
      return list;
    });
    liveCandle.modify((live) => {
      "worklet";
      if (live) live.close = 9;
      return live;
    });
    expect([seen.candles.get(), seen.close.get()]).toEqual([3, 9]);
  });

  it.each([false, true])("keeps the last snapshot while cleared data fades out (candles: %s)", async (isCandle) => {
    const { data, candles, hasData, morphT, seen } = await setup(isCandle);
    const drawn = isCandle ? seen.candles : seen.line;
    hasData.set(false);
    data.set([]);
    candles.set([]);
    expect(drawn.get()).toBe(2);
    if (isCandle) expect(seen.close.get()).toBeNull();
    morphT.set(0);
    expect(drawn.get()).toBe(0);
  });
});
