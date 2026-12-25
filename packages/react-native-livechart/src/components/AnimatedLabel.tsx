import {
  Group,
  Text as SkiaText,
  type SkFont,
} from "@shopify/react-native-skia";
import type { LabelSlot } from "../hooks/useLabelSlots";

/**
 * A single pre-allocated text label. Its slot sits off-screen while the axis has
 * fewer labels than the pool (see {@link useLabelSlots}).
 */
export function AnimatedLabel({
  slot,
  font,
  color,
}: {
  slot: LabelSlot;
  font: SkFont;
  color: string;
}) {
  return (
    <Group opacity={slot.opacity}>
      <SkiaText x={slot.x} y={slot.y} text={slot.text} font={font} color={color} />
    </Group>
  );
}
