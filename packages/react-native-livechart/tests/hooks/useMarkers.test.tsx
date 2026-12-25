import { act, renderHook } from "@testing-library/react-native";
import { useSharedValue } from "react-native-reanimated";
import type { MarkerEngineLayout } from "../../src/core/useLiveChartEngine";
import type { ChartPadding } from "../../src/draw/line";
import { useMarkers } from "../../src/hooks/useMarkers";
import { resolveMarkerCluster } from "../../src/core/resolveConfig";
import type { Marker, MarkerPressEvent } from "../../src/types";

const NO_PADDING: ChartPadding = { top: 0, right: 0, bottom: 0, left: 0 };

/** 100 s over 400 px, 0–100 over 300 px: x = (time - 900) * 4, y = 300 - value * 3. */
function useEngine() {
  return {
    canvasWidth: useSharedValue(400),
    canvasHeight: useSharedValue(300),
    timestamp: useSharedValue(1000),
    displayWindow: useSharedValue(100),
    displayMin: useSharedValue(0),
    displayMax: useSharedValue(100),
  } as unknown as MarkerEngineLayout;
}

const at = (id: string, time: number): Marker => ({ id, time, kind: "trade", value: 50 });

type Props = { active?: boolean; padding?: ChartPadding };

async function setup(
  initial: Marker[],
  { cluster, onPress = true }: { cluster?: "stacked"; onPress?: boolean } = {},
) {
  const presses: (MarkerPressEvent | null)[] = [];
  const hook = await renderHook(
    ({ active = true, padding = NO_PADDING }: Props) => {
      const engine = useEngine();
      const markers = useSharedValue<Marker[]>(initial);
      const result = useMarkers(
        engine, padding, markers, active, 16,
        onPress ? (e) => presses.push(e) : undefined,
        undefined, undefined, false,
        cluster && resolveMarkerCluster({ mode: cluster, maxBeforeGroup: 2 }),
      );
      return { ...result, engine, markers };
    },
    { initialProps: {} as Props },
  );
  const tap = async (x: number, y = 150) => {
    const { handlers } = hook.result.current.tapGesture as unknown as {
      handlers: { onEnd: (e: { x: number; y: number }, success: boolean) => void };
    };
    await act(async () => {
      handlers.onEnd({ x, y }, true);
      await Promise.resolve();
    });
    return presses.at(-1);
  };
  return { ...hook, presses, tap };
}

describe("useMarkers", () => {
  it("reports the marker under the finger, and null on a miss", async () => {
    const { tap, result } = await setup([at("a", 925), at("b", 975)]);
    expect(await tap(300)).toMatchObject({
      marker: { id: "b" }, index: 1, point: { x: 300, y: 150 }, isGrouped: false,
    });
    expect(await tap(200)).toBeNull();
    expect(result.current.hitTest(100, 150)).toBe(true);
    expect(result.current.hitTest(200, 150)).toBe(false);
  });

  it("matches the current list when no frame ran since the markers changed", async () => {
    const { tap, result } = await setup([at("a", 925), at("b", 975)]);
    expect((await tap(300))?.marker.id).toBe("b");

    result.current.markers.set([at("new", 950), at("a", 925), at("b", 975)]);
    expect((await tap(300))?.marker.id).toBe("b");
    expect((await tap(200))?.marker.id).toBe("new");

    result.current.markers.set([]);
    expect(await tap(300)).toBeNull();
    expect(result.current.hitTest(300, 150)).toBe(false);
  });

  it("follows the current viewport", async () => {
    const { tap, result } = await setup([at("a", 925)]);
    result.current.engine.timestamp.set(1010);
    expect(await tap(100)).toBeNull();
    expect((await tap(60))?.marker.id).toBe("a");
  });

  it("lists the members of a collapsed cluster", async () => {
    const { tap } = await setup([at("a", 950), at("b", 950), at("c", 950)], {
      cluster: "stacked",
    });
    const press = await tap(200);
    expect(press?.isGrouped).toBe(true);
    expect(press?.members?.map((m) => m.id)).toEqual(["a", "b", "c"]);
  });

  it("ignores markers while inactive and tolerates a missing callback", async () => {
    const { result, rerender } = await setup([at("a", 925)], { onPress: false });
    expect(result.current.hitTest(100, 150)).toBe(true);
    await rerender({ active: false });
    expect(result.current.hitTest(100, 150)).toBe(false);
  });

  it("keeps the same gesture when the layout changes", async () => {
    const { result, rerender } = await setup([at("a", 925)]);
    const before = result.current.tapGesture;
    await rerender({ padding: { ...NO_PADDING, left: 40 } });
    expect(result.current.tapGesture).toBe(before);
    expect(result.current.hitTest(130, 150)).toBe(true);
    expect(result.current.hitTest(100, 150)).toBe(false);
  });
});
