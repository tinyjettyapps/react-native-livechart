import { Path } from "@shopify/react-native-skia";
import type { useCandlePaths } from "../hooks/useCandlePaths";
import type { LiveChartPalette } from "../types";

/** One batched candle pass: two body paths and two wick paths. */
export function CandlePathBatch({
  paths,
  wickWidth,
  palette,
}: {
  paths: ReturnType<typeof useCandlePaths>;
  wickWidth: number;
  palette: Pick<LiveChartPalette, "candleUp" | "candleDown" | "wickUp" | "wickDown">;
}) {
  return (
    <>
      <Path
        path={paths.upWicksPath}
        style="stroke"
        strokeWidth={wickWidth}
        color={palette.wickUp}
      />
      <Path
        path={paths.downWicksPath}
        style="stroke"
        strokeWidth={wickWidth}
        color={palette.wickDown}
      />
      <Path path={paths.upBodiesPath} style="fill" color={palette.candleUp} />
      <Path
        path={paths.downBodiesPath}
        style="fill"
        color={palette.candleDown}
      />
    </>
  );
}
