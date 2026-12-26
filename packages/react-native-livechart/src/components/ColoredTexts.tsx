import { Picture, Skia, type SkFont } from "@shopify/react-native-skia";
import { useMemo } from "react";
import { useDerivedValue, type SharedValue } from "react-native-reanimated";

export interface ColoredText {
  text: string;
  color: string;
  x: number;
  /** Baseline. */
  y: number;
}

/**
 * Any number of short texts, drawn as one picture: a changing count or color needs
 * no text nodes held in reserve.
 */
export function ColoredTexts({ texts, font }: { texts: SharedValue<ColoredText[]>; font: SkFont }) {
  const recorder = useMemo(() => Skia.PictureRecorder(), []);
  const paint = useMemo(() => Skia.Paint(), []);
  const picture = useDerivedValue(() => {
    const canvas = recorder.beginRecording();
    for (const { text, color, x, y } of texts.get()) {
      paint.setColor(Skia.Color(color));
      canvas.drawText(text, x, y, paint, font);
    }
    return recorder.finishRecordingAsPicture();
  }, [recorder, paint, texts, font]);
  return <Picture picture={picture} />;
}
