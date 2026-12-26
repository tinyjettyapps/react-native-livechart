import { useCallback, useMemo, useState } from "react";
import type { ChartPadding } from "../draw/line";

/** What a mounted panel tells the chart about itself. */
export interface IndicatorPanelEntry {
  position: "bottom" | "top";
  height: number;
  label: string;
  formatValue: (value: number) => string;
  resizable: boolean;
  onResize: (height: number) => void;
}

interface MountedPanel extends IndicatorPanelEntry {
  id: string;
  /** The `height` its props had. The panel's own can have been dragged since. */
  givenHeight: number;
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
  const [panels, setPanels] = useState<MountedPanel[]>([]);
  const setPanel = useCallback<SetIndicatorPanel>((id, panel) => {
    setPanels((all) => {
      if (!panel) return all.filter((other) => other.id !== id);
      const last = all.find((other) => other.id === id);
      // A dragged height stays until the app passes another one.
      const height = last?.givenHeight === panel.height ? last.height : panel.height;
      const entry = { ...panel, id, height, givenHeight: panel.height };
      return last
        ? all.map((other) => (other.id === id ? entry : other))
        : [...all, entry];
    });
  }, []);
  const resizePanel = useCallback((id: string, height: number) => {
    setPanels((all) => all.map((panel) => (panel.id === id ? { ...panel, height } : panel)));
  }, []);
  const insets = useMemo(() => {
    const total = { top: 0, bottom: 0 };
    for (const { position, height } of panels) total[position] += height;
    return total;
  }, [panels]);
  return { panels, setPanel, resizePanel, insets };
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

/** Where the panels go, and what else moves because of them. */
export function useIndicatorPanelLayout(
  panels: (IndicatorPanelEntry & { id: string })[],
  insets: { top: number; bottom: number },
  /** Already includes the panels. */
  padding: ChartPadding,
  volumeBandHeight = 0,
) {
  const panelAreas = useMemo(
    () => indicatorPanelAreas(panels, padding, insets, volumeBandHeight),
    [panels, padding, insets, volumeBandHeight],
  );
  // Everything between the price plot and the time axis.
  const belowPlot = volumeBandHeight + insets.bottom;
  // With panels, the crosshair and its fade run from the topmost to the time axis.
  const crosshairPadding = useMemo(
    () =>
      panelAreas.length > 0
        ? { ...padding, top: padding.top - insets.top, bottom: padding.bottom - belowPlot }
        : padding,
    [panelAreas, padding, insets, belowPlot],
  );
  return { panelAreas, belowPlot, crosshairPadding };
}

/** Y of the side that faces the price plot. */
export function indicatorPanelEdge(
  { position, height, offset }: Pick<IndicatorPanelArea, "position" | "height" | "offset">,
  canvasHeight: number,
): number {
  "worklet";
  return position === "top" ? offset + height : canvasHeight - offset - height;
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
