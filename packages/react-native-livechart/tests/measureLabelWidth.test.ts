import type { SkFont } from "@shopify/react-native-skia";
import {
  makeLabelWidthCache,
  measureLabelWidth,
} from "../src/lib/measureFontTextWidth";

const makeFont = (scale: number) => {
  const measureText = jest.fn((text: string) => ({ width: text.length * scale }));
  return { font: { measureText } as unknown as SkFont, measureText };
};

it("remeasures for a new font, and stays bounded", () => {
  const cache = makeLabelWidthCache();
  const small = makeFont(5);
  const large = makeFont(9);
  expect(measureLabelWidth(small.font, "10", cache)).toBe(10);
  expect(measureLabelWidth(small.font, "10", cache)).toBe(10);
  expect(small.measureText).toHaveBeenCalledTimes(1);
  expect(measureLabelWidth(large.font, "10", cache)).toBe(18);
  for (let i = 0; i < 500; i++) measureLabelWidth(large.font, String(i), cache);
  expect(Object.keys(cache.widths).length).toBeLessThanOrEqual(64);
  expect(cache.size).toBe(Object.keys(cache.widths).length);
});
