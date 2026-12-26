import { render } from "@testing-library/react-native";
import React from "react";
import { useSharedValue } from "react-native-reanimated";
import { LiveChart } from "../src/components/LiveChart";
import * as crosshairHooks from "../src/hooks/useCrosshair";
import type { LiveChartProps } from "../src/types";

function Harness(props: Partial<LiveChartProps>) {
  const data = useSharedValue([{ time: 1700000000, value: 50 }]);
  const value = useSharedValue(50);
  return <LiveChart data={data} value={value} {...props} />;
}

it.each<[string, Partial<LiveChartProps>, boolean]>([
  ["by default", { scrub: true }, false],
  ["when asked", { scrub: { tracking: "relative" } }, true],
  [
    "but not under scrub-action",
    { scrub: { tracking: "relative" }, scrubAction: true },
    false,
  ],
])("tracks the finger relatively %s", async (_, props, relative) => {
  const spy = jest.spyOn(crosshairHooks, "useCrosshair");
  await render(<Harness {...props} />);
  // Followed by what a drawing and a panel edge hold on to.
  expect(spy.mock.calls.at(-1)?.at(-3)).toBe(relative);
  spy.mockRestore();
});
