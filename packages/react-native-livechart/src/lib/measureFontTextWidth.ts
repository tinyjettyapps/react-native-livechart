import type { SkFont } from "@shopify/react-native-skia";

/** Caller-owned last-value cache for repeated UI-thread text measurement. */
export interface TextWidthCache {
  /** Font used for the cached measurement. */
  font?: SkFont;
  /** Text used for the cached measurement. */
  text?: string;
  /** Cached width. */
  width?: number;
}

/**
 * Horizontal layout width for `text` via Skia `measureText` (replaces deprecated `getTextWidth`).
 * Marked worklet for use inside Reanimated `useDerivedValue`.
 */
export function measureFontTextWidth(
  font: SkFont,
  text: string,
  cache?: TextWidthCache,
): number {
  "worklet";
  if (cache?.font === font && cache.text === text && cache.width !== undefined) {
    return cache.width;
  }

  const width = font.measureText(text).width;
  if (cache) {
    cache.font = font;
    cache.text = text;
    cache.width = width;
  }
  return width;
}

/** Caller-owned widths of the labels an axis cycles through. */
export interface LabelWidthCache {
  font?: SkFont;
  widths: Record<string, number>;
  size: number;
}

/** More labels than two full axes hold; the cache restarts past it. */
const MAX_CACHED_LABELS = 64;

export function makeLabelWidthCache(): LabelWidthCache {
  return { widths: {}, size: 0 };
}

/**
 * {@link measureFontTextWidth} for axis labels: the same few texts are laid out
 * on every frame the axis moves, and each measurement is a native call.
 */
export function measureLabelWidth(
  font: SkFont,
  text: string,
  cache: LabelWidthCache,
): number {
  "worklet";
  const known = cache.font === font ? cache.widths[text] : undefined;
  if (known !== undefined) return known;
  if (cache.font !== font || cache.size >= MAX_CACHED_LABELS) {
    cache.font = font;
    cache.widths = {};
    cache.size = 0;
  }
  const width = measureFontTextWidth(font, text);
  cache.widths[text] = width;
  cache.size++;
  return width;
}
