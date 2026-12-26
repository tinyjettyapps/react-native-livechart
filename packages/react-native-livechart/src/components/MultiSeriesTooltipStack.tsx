import {
  Group,
  Text as SkiaText,
  type SkFont,
} from "@shopify/react-native-skia";
import { useDerivedValue, type SharedValue } from "react-native-reanimated";
import type { TooltipLayout } from "../hooks/crosshairShared";
import { useFields } from "../hooks/useFields";
import type { LiveChartPalette } from "../types";

// Candle tooltips have at most O/H/L/C, and the time.
const VALUE_LINES = [0, 1, 2, 3] as const;
const TIME_LINE = 4;

type StackLines = { [K in `text${number}`]: string } & { [K in `${"x" | "y"}${number}`]: number };

const LINE_FIELDS = [0, 1, 2, 3, 4].flatMap(
  (i) => [`text${i}`, `x${i}`, `y${i}`] as const,
);

/** One field per text prop, so a line that kept its value notifies nobody. */
function stackLines(lines: TooltipLayout["stackedLines"]): StackLines {
  "worklet";
  const out: StackLines = {};
  for (let i = 0; i <= TIME_LINE; i++) {
    out[`text${i}`] = "";
    out[`x${i}`] = -400;
    out[`y${i}`] = 0;
  }
  if (!lines) return out;
  let next = 0;
  for (const { text, textX, baselineY, dim } of lines) {
    const slot = dim ? TIME_LINE : next++;
    out[`text${slot}`] = text;
    out[`x${slot}`] = textX;
    out[`y${slot}`] = baselineY;
  }
  return out;
}

export function MultiSeriesTooltipStack({
  tooltipLayout,
  font,
  palette,
}: {
  tooltipLayout: SharedValue<TooltipLayout>;
  font: SkFont;
  palette: LiveChartPalette;
}) {
  const lines = useDerivedValue(() => stackLines(tooltipLayout.get().stackedLines));
  const fields = useFields(lines, LINE_FIELDS);
  return (
    <Group>
      {[...VALUE_LINES, TIME_LINE].map((i) => (
        <SkiaText
          key={i}
          x={fields[`x${i}`]}
          y={fields[`y${i}`]}
          text={fields[`text${i}`]}
          font={font}
          color={i === TIME_LINE ? palette.gridLabel : palette.tooltipText}
        />
      ))}
    </Group>
  );
}
