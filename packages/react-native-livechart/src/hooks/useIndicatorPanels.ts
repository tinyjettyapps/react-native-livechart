import { useCallback, useMemo, useState } from "react";
import type { ChartPadding } from "../draw/line";

/** What a mounted panel tells the chart about itself. */
export interface IndicatorPanelEntry {
  position: "bottom" | "top";
  height: number;
  label: string;
  formatValue: (value: number) => string;
}

/** A panel's box. `top` is known for panels above the plot, `bottom` for those below. */
export interface IndicatorPanelArea extends IndicatorPanelEntry {
  id: string;
  /** Distance (px) to the canvas edge on the panel's own side. */
  offset: number;
}

export type SetIndicatorPanel = (id: string, panel: IndicatorPanelEntry | null) => void;

/**
 * The panels mounted among the chart's children. They draw inside the Skia canvas,
 * but the space they need is part of the chart's layout, so each one reports here.
 */
export function useIndicatorPanels() {
  const [panels, setPanels] = useState<(IndicatorPanelEntry & { id: string })[]>([]);
  const setPanel = useCallback<SetIndicatorPanel>((id, panel) => {
    setPanels((all) => {
      if (!panel) return all.filter((other) => other.id !== id);
      const entry = { ...panel, id };
      return all.some((other) => other.id === id)
        ? all.map((other) => (other.id === id ? entry : other))
        : [...all, entry];
    });
  }, []);
  const insets = useMemo(() => {
    const total = { top: 0, bottom: 0 };
    for (const { position, height } of panels) total[position] += height;
    return total;
  }, [panels]);
  return { panels, setPanel, insets };
}

/** Where each panel goes, given the padding that already includes them all. */
export function indicatorPanelAreas(
  panels: (IndicatorPanelEntry & { id: string })[],
  padding: ChartPadding,
  insets: { top: number; bottom: number },
  volumeBandHeight: number,
): IndicatorPanelArea[] {
  // Both sides stack downwards: from the chart's top edge, and from the plot.
  let top = padding.top - insets.top;
  let bottom = padding.bottom - volumeBandHeight;
  return panels.map((panel) => {
    if (panel.position === "bottom") return { ...panel, offset: (bottom -= panel.height) };
    const offset = top;
    top += panel.height;
    return { ...panel, offset };
  });
}

/** Padding that leaves exactly the panel's box, `inset` px smaller at the top. */
export function indicatorPanelPadding(
  { position, height, offset }: Pick<IndicatorPanelArea, "position" | "height" | "offset">,
  left: number,
  right: number,
  canvasHeight: number,
  inset = 0,
): ChartPadding {
  "worklet";
  const top = position === "top" ? offset : canvasHeight - offset - height;
  return { left, right, top: top + inset, bottom: canvasHeight - top - height };
}
