import type { ReferenceTagStack } from "../math/referenceTagStack";
import {
  Group,
  Path,
  RoundedRect,
  Text,
  type SkFont,
} from "@shopify/react-native-skia";
import { useDerivedValue, type SharedValue } from "react-native-reanimated";
import type { ReferenceLineLayout, ValueBadgeLayout } from "../hooks/useReferenceLine";
import { useFields } from "../hooks/useFields";
import { usePathBuilder } from "../hooks/usePathBuilder";
import { resolveReferenceBadge } from "../math/referenceLines";
import type { LiveChartPalette, ReferenceLine } from "../types";

function useValueTagTransform(stack: SharedValue<ReferenceTagStack> | undefined, index: number) {
  return useDerivedValue(() => [{ translateY: stack?.get().valueOffsets[index] ?? 0 }]);
}

const NO_PILL: Omit<ValueBadgeLayout, "chevronCx"> = { x: 0, y: 0, w: 0, h: 0, text: "", textX: 0, textY: 0 };
const DRAWN_FIELDS = ["opacity", "x", "y", "w", "h", "text", "textX", "textY"] as const;

function ValueChevron({ layout, color }: { layout: SharedValue<ReferenceLineLayout>; color: string }) {
  const builder = usePathBuilder();
  const chevron = useDerivedValue(() => {
    const b = builder.get();
    const l = layout.get();
    const pill = l.valueBadge;
    if (pill && pill.chevronCx >= 0) {
      const cx = pill.chevronCx;
      const cy = pill.y + pill.h / 2;
      const sign = l.chevronUp ? 1 : -1;
      b.moveTo(cx - 4, cy + sign * 4);
      b.lineTo(cx, cy - sign * 4);
      b.lineTo(cx + 4, cy + sign * 4);
    }
    return b.detach();
  });
  return (
    <Path path={chevron} color={color} style="stroke" strokeWidth={1.5} strokeCap="round" strokeJoin="round" />
  );
}

export function ReferenceValueBadge({
  layout,
  line,
  font,
  palette,
  hidden,
  tagStack,
  index = 0,
}: {
  layout: SharedValue<ReferenceLineLayout>;
  line: ReferenceLine;
  font: SkFont;
  palette: LiveChartPalette;
  hidden: SharedValue<boolean>;
  tagStack?: SharedValue<ReferenceTagStack>;
  index?: number;
}) {
  const cfg = typeof line.valueBadge === "object" ? line.valueBadge : {};
  const color = line.color ?? palette.refLine;
  const drawn = useDerivedValue(() => {
    const pill = layout.get().valueBadge;
    return { opacity: pill && !hidden.get() ? 1 : 0, ...(pill ?? NO_PILL) };
  });
  const { opacity, x, y, w, h, text, textX, textY } = useFields(drawn, DRAWN_FIELDS);
  const transform = useValueTagTransform(tagStack, index);
  return (
    <Group opacity={opacity} transform={tagStack ? transform : undefined}>
      <RoundedRect
        x={x}
        y={y}
        width={w}
        height={h}
        r={cfg.radius ?? line.badgeRadius ?? 5}
        color={cfg.background ?? line.badgeBackground ?? palette.tooltipBg}
      />
      <RoundedRect
        x={x}
        y={y}
        width={w}
        height={h}
        r={cfg.radius ?? line.badgeRadius ?? 5}
        color={cfg.borderColor ?? line.badgeBorderColor ?? color}
        style="stroke"
        strokeWidth={cfg.borderWidth ?? 1}
      />
      {/* The name badge has it when there is one. */}
      {resolveReferenceBadge(line) ? null : <ValueChevron layout={layout} color={color} />}
      <Text
        x={textX}
        y={textY}
        text={text}
        font={font}
        color={
          cfg.textColor ?? line.labelColor ?? line.color ?? palette.refLabel
        }
      />
    </Group>
  );
}
