import {
  Group,
  Path,
  Picture,
  Skia,
  type SkFont,
  type SkPicture,
  type SkPictureRecorder,
  type SkRect,
  type SkRSXform,
} from "@shopify/react-native-skia";
import { useCallback, useMemo, useRef, useState } from "react";
import { PixelRatio } from "react-native";
import {
  useDerivedValue,
  useAnimatedReaction,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import type { MarkerEngineLayout } from "../core/useLiveChartEngine";
import type { ChartPadding } from "../draw/line";
import { usePathBuilder } from "../hooks/usePathBuilder";
import {
  BADGE_TEXT_SCALE,
  buildMarkerAtlas,
  defaultMarkerColor,
  GROUP_BADGE_SIG,
  groupBgSig,
  groupCountText,
  groupCountTextWidth,
  groupGlyphSig,
  isConnectorMarker,
  isSameAtlasInput,
  markerAppearanceSig,
  type AtlasCell,
  type MarkerAtlasPalette,
} from "../draw/markerAtlas";
import {
  markersSignature,
  projectMarkers,
  projectPoint,
  type ProjectedMarker,
} from "../math/markers";
import {
  clusterMarkers,
  type ResolvedMarkerCluster,
} from "../math/markerCluster";
import type {
  LiveChartPalette,
  LiveChartPoint,
  Marker,
  MarkerGroupBadge,
  MarkerRenderContext,
  SeriesConfig,
} from "../types";

const OFF = -9999;

/** One frame of atlas blits. RSXforms are pooled: the picture copies them. */
interface SpriteBatch {
  pool: SkRSXform[];
  transforms: SkRSXform[];
  sprites: SkRect[];
}

function pushSprite(
  batch: SpriteBatch,
  rect: SkRect,
  scale: number,
  x: number,
  y: number,
): void {
  "worklet";
  const i = batch.sprites.length;
  if (i < batch.pool.length) batch.pool[i].set(scale, 0, x, y);
  else batch.pool.push(Skia.RSXform(scale, 0, x, y));
  batch.transforms.push(batch.pool[i]);
  batch.sprites.push(rect);
}

function emptyPicture(recorder: SkPictureRecorder): SkPicture {
  recorder.beginRecording();
  return recorder.finishRecordingAsPicture();
}

/** Size of the `showGroupCount` corner badge relative to a full count badge. */
const GROUP_CORNER_SCALE = 0.62;
/** How far the corner count badge sits toward the glyph's top-right corner
 *  (1 = centered exactly on the corner; < 1 pulls it inward). */
const GROUP_CORNER_INSET = 0.82;

/**
 * Append a collapsed-cluster count badge (round bg + centered, proportionally
 * laid-out digits) to the atlas blit lists at `(cx, cy)`, scaled by `mul` — full
 * size as the default group badge, shrunk in a glyph's corner for `showGroupCount`.
 *
 * A **module-level** worklet (not a closure inside the per-frame derived value):
 * the batch is passed in by reference so the pushes land on the real per-frame
 * lists. A nested `"worklet"` closure would capture them by
 * serialized copy, so its pushes would be silently dropped and the badge never drawn.
 */
function pushGroupCountBadge(
  batch: SpriteBatch,
  cells: Record<string, AtlasCell>,
  digitWidths: Record<string, number>,
  invScale: number,
  cx: number,
  cy: number,
  repColor: string,
  count: number,
  mul: number,
  letterSpacing: number,
): void {
  "worklet";
  const text = groupCountText(count);
  const bg = cells[groupBgSig(repColor)];
  if (bg) {
    pushSprite(batch, bg.rect, invScale * mul, cx - (bg.w * mul) / 2, cy - (bg.h * mul) / 2);
  }
  // Lay digits out proportionally (each by its own ink width), centered. The
  // configurable spacing is applied between glyph ink bounds, not inferred from
  // the widest digit — proportional fonts otherwise overlap narrow digits.
  const S = BADGE_TEXT_SCALE;
  const totalW = groupCountTextWidth(text, digitWidths, letterSpacing);
  let dx = cx - (totalW * mul) / 2;
  for (let c = 0; c < text.length; c++) {
    const w = (digitWidths[text[c]] ?? 0) * S * mul;
    const gc = cells[groupGlyphSig(text[c])];
    if (gc) {
      const gcx = dx + w / 2;
      pushSprite(
        batch,
        gc.rect,
        invScale * S * mul,
        gcx - (gc.w * S * mul) / 2,
        cy - (gc.h * S * mul) / 2,
      );
    }
    dx += w + letterSpacing * mul;
  }
}

/**
 * Self-projecting fallback for the axis-anchored kinds (graduation stem + flag,
 * clawback box) that can't be fixed-size atlas sprites. Rare, so the per-glyph
 * worklet cost here is negligible; each glyph still projects its OWN marker so
 * reordering the array can't make it flash another marker's position.
 */
function ConnectorGlyph({
  marker,
  markers,
  color,
  engine,
  padding,
  seriesSV,
  lineDataSV,
  lineLinear,
  axisY,
}: {
  marker: Marker;
  markers: SharedValue<Marker[]>;
  color: string;
  engine: MarkerEngineLayout;
  padding: ChartPadding;
  seriesSV?: SharedValue<SeriesConfig[]>;
  lineDataSV?: SharedValue<LiveChartPoint[]>;
  lineLinear?: boolean;
  axisY: SharedValue<number>;
}) {
  const { id, kind } = marker;
  // Snapshot identity controls the React tree. Read the current anchor on the
  // UI thread, including same-ID edits and in-place SharedValue.modify updates.
  const index = useDerivedValue(() => markers.get().findIndex(item => item.id === id));
  const layout = useDerivedValue(() => {
    const current = markers.get()[index.get()];
    if (current?.id !== id || current.kind !== kind || !isConnectorMarker(current)) return null;
    return projectPoint(current.time, current.value, current.seriesId, {
      canvasWidth: engine.canvasWidth.get(),
      canvasHeight: engine.canvasHeight.get(),
      padTop: padding.top,
      padBottom: padding.bottom,
      padLeft: padding.left,
      padRight: padding.right,
      timestamp: engine.timestamp.get(),
      tipTime: engine.tipTime?.get(),
      displaySeriesValues: engine.displaySeriesValues?.get(),
      smoothRecordedTail: engine.smoothRecordedTail?.get(),
      displayWindow: engine.displayWindow.get(),
      displayMin: engine.displayMin.get(),
      displayMax: engine.displayMax.get(),
      isLog: engine.isLog,
      series: seriesSV?.get(),
      lineData: lineDataSV?.get(),
      lineLinear,
    });
  });

  const opacity = useDerivedValue(() => (layout.get()?.visible ? 1 : 0));

  const glyphBuilder = usePathBuilder();

  const glyphPath = useDerivedValue(() => {
    const b = glyphBuilder.value;
    const l = layout.get();
    if (l?.visible) {
      const x = l.x;
      const y = l.y;
      if (kind === "graduation") {
        b.moveTo(x, axisY.get());
        b.lineTo(x, y);
        b.moveTo(x, y - 7);
        b.lineTo(x + 8, y - 4);
        b.lineTo(x, y - 1);
        b.close();
      } else if (kind === "clawback") {
        const s = 5;
        const ay = axisY.get() - s;
        b.moveTo(x - s, ay);
        b.lineTo(x + s, ay);
        b.lineTo(x + s, ay + s * 2);
        b.lineTo(x - s, ay + s * 2);
        b.close();
      }
    }
    return b.detach();
  });

  const fill = kind === "clawback";
  return (
    <Group opacity={opacity}>
      <Path
        path={glyphPath}
        color={color}
        style={fill ? "fill" : "stroke"}
        strokeWidth={1.5}
        strokeCap="round"
        strokeJoin="round"
      />
    </Group>
  );
}

/**
 * Renders the `markers` SharedValue as canvas glyphs.
 *
 * Every "stamp" glyph (icon, pill, image, and the trade/winner/boost shapes) is
 * pre-rasterized once per distinct appearance into a single packed atlas image,
 * then drawn each frame with ONE `drawAtlas` call recorded by a single worklet —
 * so per-frame UI-thread cost is one mapper + one draw, not O(markers × ~9
 * derived values + N Skia subtrees). Axis-anchored kinds (graduation/clawback)
 * fall back to `ConnectorGlyph`.
 *
 * Glyph precedence per marker: `image` → `icon` (text) → built-in `kind` shape.
 */
type MarkerOverlayProps = {
  markers: SharedValue<Marker[]>;
  engine: MarkerEngineLayout;
  padding: ChartPadding;
  palette: LiveChartPalette;
  font: SkFont;
  /** Multi-series data, used to anchor markers by `seriesId`. */
  series?: SharedValue<SeriesConfig[]>;
  /** Single-series line data; anchors markers that omit `value`. */
  lineData?: SharedValue<LiveChartPoint[]>;
  /** Single-series line is drawn linear — anchor `lineData` markers on the chord. */
  lineLinear?: boolean;
  /**
   * When provided, markers it returns an element for are rendered as RN views by
   * `CustomMarkerOverlay` instead — so they're excluded from the atlas here to
   * avoid a (blurry) glyph drawn behind the custom element.
   */
  renderMarker?: (marker: Marker, ctx: MarkerRenderContext) => unknown;
  /** Collision config; `"stacked"` fans/collapses co-located markers. */
  cluster: ResolvedMarkerCluster;
  /** Fades every glyph. A picture ignores the opacity of an enclosing `Group`,
   *  so pass it here instead of wrapping the overlay. */
  opacity?: SharedValue<number>;
};

function useMarkerOverlayModel({
  markers,
  engine,
  padding,
  palette,
  font,
  series,
  lineData,
  lineLinear,
  renderMarker,
  cluster,
  opacity,
}: MarkerOverlayProps) {
  // Seed from the current markers at mount; the reaction below keeps it in sync.
  const [snapshot, setSnapshot] = useState<Marker[]>(() =>
    markers.get().slice(),
  );

  // Read the `markers` prop from closure rather than a SharedValue passed
  // through `scheduleOnRN` (which loses `.get()`); mirrors the data model.
  const pull = useCallback(() => {
    setSnapshot(markers.get().slice());
  }, [markers]);

  useAnimatedReaction(
    () => markersSignature(markers.get()),
    /* istanbul ignore next -- scheduleOnRN from UI-thread reaction */
    (sig, prev) => {
      if (sig !== prev) scheduleOnRN(pull);
    },
    [markers, pull],
  );

  // Ids of markers the consumer renders as custom RN views (CustomMarkerOverlay).
  // Stabilized via a string key so an inline `renderMarker` that returns the same
  // set doesn't churn `customIds`' identity (which the per-frame worklet captures).
  const customKey = useMemo(() => {
    if (!renderMarker) return "";
    let k = "";
    for (let i = 0; i < snapshot.length; i++) {
      const m = snapshot[i];
      // Detection ctx (an element-vs-null result must not depend on cluster
      // state — see CustomMarkerOverlay); the live ctx is applied there.
      const ctx: MarkerRenderContext = {
        index: i,
        isGrouped: false,
        groupCount: 0,
        side: m.side ?? "center",
      };
      if (renderMarker(m, ctx) != null) k += `${m.id}\x1f`;
    }
    return k;
  }, [snapshot, renderMarker]);
  const customIds = useMemo<Record<string, true>>(() => {
    const o: Record<string, true> = {};
    for (const id of customKey.split("\x1f")) if (id) o[id] = true;
    return o;
  }, [customKey]);

  // Rasterize at the screen's device-pixel ratio so sprites stay crisp on
  // retina canvases instead of being upscaled from a logical-sized texture.
  const dpr = PixelRatio.get();
  const clusterStacked = cluster.mode === "stacked";
  const [paletteBgR, paletteBgG, paletteBgB] = palette.bgRgb;
  const paletteLine = palette.line;
  const paletteRefLine = palette.refLine;
  const paletteDotUp = palette.dotUp;
  const paletteRefLabel = palette.refLabel;
  const atlasPalette = useMemo<MarkerAtlasPalette>(
    () => ({
      bgRgb: [paletteBgR, paletteBgG, paletteBgB],
      line: paletteLine,
      refLine: paletteRefLine,
      dotUp: paletteDotUp,
      refLabel: paletteRefLabel,
    }),
    [
      paletteBgR,
      paletteBgG,
      paletteBgB,
      paletteLine,
      paletteRefLine,
      paletteDotUp,
      paletteRefLabel,
    ],
  );
  // A dedicated group badge (object form) bakes one extra atlas cell; its image
  // identity + styling drive the rebuild key alongside the marker appearances.
  const groupBadgeCfg =
    typeof cluster.groupBadge === "object" ? cluster.groupBadge : undefined;
  const hasGroupBadge = groupBadgeCfg !== undefined;
  const groupBadgeImage = groupBadgeCfg?.image;
  const groupBadgeIcon = groupBadgeCfg?.icon;
  const groupBadgeColor = groupBadgeCfg?.color;
  const groupBadgePill = groupBadgeCfg?.pill;
  const groupBadgeSize = groupBadgeCfg?.size;
  const groupBadgeLetterSpacing = groupBadgeCfg?.letterSpacing;
  const atlasGroupBadge = useMemo<MarkerGroupBadge | undefined>(
    () =>
      hasGroupBadge
        ? {
            image: groupBadgeImage,
            icon: groupBadgeIcon,
            color: groupBadgeColor,
            pill: groupBadgePill,
            size: groupBadgeSize,
            letterSpacing: groupBadgeLetterSpacing,
          }
        : undefined,
    [
      hasGroupBadge,
      groupBadgeImage,
      groupBadgeIcon,
      groupBadgeColor,
      groupBadgePill,
      groupBadgeSize,
      groupBadgeLetterSpacing,
    ],
  );
  // Re-rasterize only when a new appearance shows up, not for every new marker:
  // a stream of same-looking trades keeps one texture.
  const drawn = useMemo(
    () => snapshot.filter((m) => !customIds[m.id]),
    [snapshot, customIds],
  );
  const [atlasMarkers, setAtlasMarkers] = useState(drawn);
  if (!isSameAtlasInput(atlasMarkers, drawn)) setAtlasMarkers(drawn);
  const atlas = useMemo(
    () =>
      buildMarkerAtlas(
        atlasMarkers,
        atlasPalette,
        font,
        dpr,
        clusterStacked,
        atlasGroupBadge,
      ),
    [
      atlasMarkers,
      atlasPalette,
      font,
      dpr,
      clusterStacked,
      atlasGroupBadge,
    ],
  );
  const cells: Record<string, AtlasCell> = atlas.cells;
  const atlasImage = atlas.image;
  const digitWidths = atlas.digitWidths;
  // Inverse of the texture's device-pixel scale; shrinks each hi-res cell back
  // to its logical on-canvas size in the per-frame blit.
  const invScale = 1 / atlas.scale;

  const projRef = useRef<ProjectedMarker[] | null>(null);
  if (projRef.current === null) projRef.current = [];
  const batchRef = useRef<SpriteBatch | null>(null);
  if (batchRef.current === null) {
    batchRef.current = { pool: [], transforms: [], sprites: [] };
  }
  // One recorder for the overlay's lifetime: Skia reports each as 1 MB of memory
  // pressure, so one per frame would keep the garbage collector running.
  const recorder = useMemo(() => Skia.PictureRecorder(), []);
  const nothing = useMemo(() => emptyPicture(recorder), [recorder]);
  const paint = useMemo(() => {
    const p = Skia.Paint();
    p.setAntiAlias(true);
    return p;
  }, []);

  // Single per-frame worklet: project all markers, then record one `drawAtlas`.
  // Skia reads each animated prop separately, and a UI frame can land between
  // two reads while React re-records the canvas. Separate `transforms` and
  // `sprites` props could then differ in length, which native Skia treats as
  // fatal, and a rebuilt texture could be paired with the previous source rects.
  // One picture carries the texture, rects, and transforms of a single frame.
  const picture = useDerivedValue(() => {
    const alpha = opacity ? opacity.get() : 1;
    if (!atlasImage || alpha <= 0) return nothing;
    const ms = markers.get();
    const buf = projRef.current!;
    projectMarkers(ms, buf, {
      canvasWidth: engine.canvasWidth.get(),
      canvasHeight: engine.canvasHeight.get(),
      padTop: padding.top,
      padBottom: padding.bottom,
      padLeft: padding.left,
      padRight: padding.right,
      timestamp: engine.timestamp.get(),
      tipTime: engine.tipTime?.get(),
      displaySeriesValues: engine.displaySeriesValues?.get(),
      smoothRecordedTail: engine.smoothRecordedTail?.get(),
      displayWindow: engine.displayWindow.get(),
      displayMin: engine.displayMin.get(),
      displayMax: engine.displayMax.get(),
      isLog: engine.isLog,
      series: series?.get(),
      lineData: lineData?.get(),
      lineLinear,
    });
    clusterMarkers(ms, buf, {
      config: cluster,
      minY: 0,
      maxY: engine.canvasHeight.get(),
    });
    const batch = batchRef.current!;
    batch.transforms.length = 0;
    batch.sprites.length = 0;
    for (let i = 0; i < ms.length; i++) {
      const pt = buf[i];
      // Collapsed-cluster members fold into their representative's badge.
      if (!pt.visible || pt.hidden) continue;
      const m = ms[i];
      if (isConnectorMarker(m)) continue;
      // Custom-rendered markers are floated as RN views, not drawn here.
      if (customIds[m.id]) continue;
      // Collapsed cluster. By default a round count badge; with
      // `groupBadge: "marker"` the representative marker's own glyph, or with a
      // `MarkerGroupBadge` object a dedicated baked badge — either optionally
      // carrying a corner count, all within this one `drawAtlas`.
      if (pt.isGrouped) {
        const repColor = m.color ?? defaultMarkerColor(m.kind, palette);
        const gb = cluster.groupBadge;
        // Pick the non-count glyph cell: a dedicated group badge (object form)
        // or the representative marker's own appearance.
        const glyphCell =
          typeof gb === "object" && gb !== null
            ? cells[GROUP_BADGE_SIG]
            : gb === "marker"
              ? cells[markerAppearanceSig(m)]
              : undefined;
        if (glyphCell) {
          pushSprite(
            batch,
            glyphCell.rect,
            invScale,
            pt.x - glyphCell.w / 2,
            pt.y - glyphCell.h / 2,
          );
          if (cluster.showGroupCount) {
            pushGroupCountBadge(
              batch,
              cells,
              digitWidths,
              invScale,
              pt.x + (glyphCell.w / 2) * GROUP_CORNER_INSET,
              pt.y - (glyphCell.h / 2) * GROUP_CORNER_INSET,
              repColor,
              pt.groupCount,
              GROUP_CORNER_SCALE,
              groupBadgeCfg?.letterSpacing ?? 0,
            );
          }
          continue;
        }
        // Default — or fall back here when a non-count badge has no baked cell
        // (e.g. an empty group-badge config): the round count badge.
        pushGroupCountBadge(
          batch,
          cells,
          digitWidths,
          invScale,
          pt.x,
          pt.y,
          repColor,
          pt.groupCount,
          1,
          groupBadgeCfg?.letterSpacing ?? 0,
        );
        continue;
      }
      const cell = cells[markerAppearanceSig(m)];
      if (!cell) continue;
      // Center the cell on the projected point. The cell's source rect is in
      // device pixels, so scale by 1/dpr to land it at its logical size.
      pushSprite(batch, cell.rect, invScale, pt.x - cell.w / 2, pt.y - cell.h / 2);
    }
    if (batch.sprites.length === 0) return nothing;
    paint.setAlphaf(alpha);
    recorder
      .beginRecording()
      .drawAtlas(atlasImage, batch.sprites, batch.transforms, paint);
    return recorder.finishRecordingAsPicture();
  }, [
    atlasImage,
    recorder,
    nothing,
    paint,
    opacity,
    cells,
    customIds,
    invScale,
    digitWidths,
    markers,
    engine,
    padding,
    palette,
    series,
    lineData,
    lineLinear,
    cluster,
  ]);
  const axisY = useDerivedValue(
    () => engine.canvasHeight.get() - padding.bottom,
  );

  const connectors = snapshot.filter(isConnectorMarker);

  return { picture, connectors, axisY };
}

export function MarkerOverlay(props: MarkerOverlayProps) {
  const { engine, padding, palette, series, lineData, lineLinear, opacity } = props;
  const { picture, connectors, axisY } = useMarkerOverlayModel(props);
  return (
    <Group>
      <Picture picture={picture} />
      {connectors.length > 0 && (
        <Group opacity={opacity ?? 1}>
          {connectors.map((m) => (
            <ConnectorGlyph
              key={m.id}
              marker={m}
              markers={props.markers}
              color={m.color ?? defaultMarkerColor(m.kind, palette)}
              engine={engine}
              padding={padding}
              seriesSV={series}
              lineDataSV={lineData}
              lineLinear={lineLinear}
              axisY={axisY}
            />
          ))}
        </Group>
      )}
    </Group>
  );
}
