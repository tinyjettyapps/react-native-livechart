import {
  Circle,
  Group,
  RoundedRect,
  Text as SkiaText,
  type SkFont,
} from "@shopify/react-native-skia";
import { useState, type ReactNode } from "react";
import {
  useDerivedValue,
  type DerivedValue,
  type SharedValue,
} from "react-native-reanimated";
import type { ResolvedPerSeriesTooltipConfig } from "../core/resolveConfig";
import type { TooltipLayout } from "../hooks/crosshairShared";
import { useFields } from "../hooks/useFields";
import type { LiveChartPalette } from "../types";

type TooltipLayoutValue =
  | SharedValue<TooltipLayout>
  | DerivedValue<TooltipLayout>;

const NUMBERS = [
  "opacity", "x", "y", "w", "h", "baselineY", "textX", "anchorX", "anchorY", "dotX", "dotY", "labelX", "valueX",
] as const;
const TEXTS = ["text", "label", "value", "color"] as const;

/** Every prop of every label, numbered: 0 is the time and 1 the first series. */
type LabelFields = { [K in `${(typeof NUMBERS)[number]}${number}`]: number } & {
  [K in `${(typeof TEXTS)[number]}${number}`]: string;
} & { [K in `clip${number}`]: { x: number; y: number; width: number; height: number } };

const labelKeys = (count: number) =>
  Array.from({ length: count + 1 }, (_, i) =>
    [...NUMBERS, ...TEXTS, "clip" as const].map((name) => `${name}${i}` as const),
  ).flat();

/** One field per prop, so that a label's part that kept its value notifies nobody. */
function labelFields(perSeries: TooltipLayout["perSeries"], count: number): LabelFields {
  "worklet";
  const out: LabelFields = {};
  for (let i = 0; i <= count; i++) {
    const time = i === 0 ? perSeries?.timePill : undefined;
    const pill = i > 0 ? perSeries?.pills[i - 1] : undefined;
    const { x = -400, y = 0, w = 0, h = 0, baselineY = 0 } = time ?? pill ?? {};
    out[`opacity${i}`] = time || pill ? 1 : 0;
    out[`x${i}`] = x;
    out[`y${i}`] = y;
    out[`w${i}`] = w;
    out[`h${i}`] = h;
    out[`clip${i}`] = { x, y, width: w, height: h };
    out[`baselineY${i}`] = baselineY;
    out[`text${i}`] = time?.text ?? "";
    out[`textX${i}`] = time?.textX ?? -400;
    out[`anchorX${i}`] = pill?.anchorX ?? -400;
    out[`anchorY${i}`] = pill?.anchorY ?? -400;
    out[`dotX${i}`] = pill?.dotX ?? -400;
    out[`dotY${i}`] = pill?.dotY ?? -400;
    out[`color${i}`] = pill?.color ?? "#000000";
    out[`label${i}`] = pill?.label ?? "";
    out[`labelX${i}`] = pill?.labelX ?? -400;
    out[`value${i}`] = pill?.value ?? "";
    out[`valueX${i}`] = pill?.valueX ?? -400;
  }
  return out;
}

type Fields = { [K in keyof LabelFields]: SharedValue<LabelFields[K]> };

function Box({
  index,
  fields,
  radius,
  background,
  borderColor,
}: {
  index: number;
  fields: Fields;
  radius: number;
  background: string;
  borderColor: string;
}) {
  const box = {
    x: fields[`x${index}`],
    y: fields[`y${index}`],
    width: fields[`w${index}`],
    height: fields[`h${index}`],
    r: radius,
  };
  return (
    <>
      <RoundedRect {...box} color={background} />
      <RoundedRect {...box} color={borderColor} style="stroke" strokeWidth={1} />
    </>
  );
}

interface PerSeriesTooltipOverlayProps {
  layout: TooltipLayoutValue;
  font: SkFont;
  palette: LiveChartPalette;
  config: ResolvedPerSeriesTooltipConfig;
  seriesCount: number;
  /** Active crosshair opacity; idle `alwaysShow` pills stay fully visible. */
  opacity?: SharedValue<number> | DerivedValue<number>;
  tooltipBackground?: string;
  tooltipColor?: string;
  tooltipBorderColor?: string;
  /** Indicator values, drawn in the time pill below the time. */
  indicatorRows?: ReactNode;
}

/** Skia-only per-series tooltip renderer; every position is SharedValue-driven. */
export function PerSeriesTooltipOverlay(props: PerSeriesTooltipOverlayProps) {
  // Its shared values are made once, for this many labels.
  return <Labels key={props.seriesCount} {...props} />;
}

function Labels({
  layout,
  font,
  palette,
  config,
  seriesCount,
  opacity,
  tooltipBackground,
  tooltipColor,
  tooltipBorderColor,
  indicatorRows,
}: PerSeriesTooltipOverlayProps) {
  const timeBackground =
    config.timePillBackground ?? tooltipBackground ?? palette.tooltipBg;
  const timeColor = config.timePillColor ?? tooltipColor ?? palette.tooltipText;
  const timeBorder =
    config.timePillBorderColor ?? tooltipBorderColor ?? palette.tooltipBorder;
  const seriesBackground =
    config.seriesPillBackground ?? tooltipBackground ?? palette.tooltipBg;
  const seriesLabelColor =
    config.seriesPillLabelColor ?? tooltipColor ?? palette.tooltipText;
  const seriesBorder =
    config.seriesPillBorderColor ?? tooltipBorderColor ?? palette.tooltipBorder;

  const [keys] = useState(() => labelKeys(seriesCount));
  const [start] = useState(() => labelFields(undefined, seriesCount));
  const values = useDerivedValue(() => labelFields(layout.get().perSeries, seriesCount));
  const fields: Fields = useFields(values, keys, start);

  return (
    <Group opacity={opacity}>
      <Group opacity={fields.opacity0}>
        <Box
          index={0}
          fields={fields}
          radius={config.timePillRadius}
          background={timeBackground}
          borderColor={timeBorder}
        />
        <Group clip={fields.clip0}>
          <SkiaText
            x={fields.textX0}
            y={fields.baselineY0}
            text={fields.text0}
            font={font}
            color={timeColor}
          />
        </Group>
      </Group>
      {indicatorRows}
      {Array.from({ length: seriesCount }, (_, series) => {
        const i = series + 1;
        return (
          <Group key={i} opacity={fields[`opacity${i}`]}>
            <Circle
              cx={fields[`anchorX${i}`]}
              cy={fields[`anchorY${i}`]}
              r={config.intersectionDotSize / 2}
              color={fields[`color${i}`]}
            />
            <Box
              index={i}
              fields={fields}
              radius={config.seriesPillRadius}
              background={seriesBackground}
              borderColor={seriesBorder}
            />
            <Group clip={fields[`clip${i}`]}>
              <Circle
                cx={fields[`dotX${i}`]}
                cy={fields[`dotY${i}`]}
                r={config.seriesPillDotSize / 2}
                color={fields[`color${i}`]}
              />
              <SkiaText
                x={fields[`labelX${i}`]}
                y={fields[`baselineY${i}`]}
                text={fields[`label${i}`]}
                font={font}
                color={seriesLabelColor}
              />
              <SkiaText
                x={fields[`valueX${i}`]}
                y={fields[`baselineY${i}`]}
                text={fields[`value${i}`]}
                font={font}
                color={config.seriesPillValueColor ?? seriesLabelColor}
              />
            </Group>
          </Group>
        );
      })}
    </Group>
  );
}
