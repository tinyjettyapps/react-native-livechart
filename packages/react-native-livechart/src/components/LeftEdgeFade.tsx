import { Group, LinearGradient, Rect, vec } from "@shopify/react-native-skia";

import type { SharedValue } from "react-native-reanimated";
import type { ChartEngineLayout } from "../core/useLiveChartEngine";
import { parseColorRgba } from "../theme";

export function LeftEdgeFade({
  paddingLeft,
  fadeWidth,
  startColor,
  endColor,
  engine,
  opaqueBackgroundRgb,
  clip,
}: {
  paddingLeft: number;
  fadeWidth: number;
  startColor: string;
  endColor: string;
  engine: ChartEngineLayout;
  /** When set, paint the owned background instead of erasing destination alpha. */
  opaqueBackgroundRgb?: [number, number, number];
  clip?: SharedValue<{ x: number; y: number; width: number; height: number }>;
}) {
  const rectWidth = paddingLeft + fadeWidth;
  // The rect is as tall as the canvas; nothing else in the engine moves it.
  const { canvasHeight: height } = engine;

  const gStart = vec(paddingLeft, 0);
  const gEnd = vec(paddingLeft + fadeWidth, 0);
  const colors = opaqueBackgroundRgb
    ? [
        `rgba(${opaqueBackgroundRgb[0]},${opaqueBackgroundRgb[1]},${opaqueBackgroundRgb[2]},${parseColorRgba(startColor)[3]})`,
        `rgba(${opaqueBackgroundRgb[0]},${opaqueBackgroundRgb[1]},${opaqueBackgroundRgb[2]},${parseColorRgba(endColor)[3]})`,
      ]
    : [startColor, endColor];

  return (
    <Group blendMode={opaqueBackgroundRgb ? undefined : "dstOut"} clip={clip}>
      <Rect x={0} y={0} width={rectWidth} height={height}>
        <LinearGradient start={gStart} end={gEnd} colors={colors} />
      </Rect>
    </Group>
  );
}
