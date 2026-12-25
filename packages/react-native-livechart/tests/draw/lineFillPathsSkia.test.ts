/** @jest-environment node */
import type { SkPathBuilder } from "@shopify/react-native-skia";
import CanvasKitInit from "canvaskit-wasm";
import { TextDecoder } from "util";
import { buildLineFillPaths } from "../../src/draw/lineFillPaths";
import { drawSpline, makeSplineScratch } from "../../src/math/spline";

// The fill copies the finished line with `addPath` and keeps drawing the same
// contour. Checked against real Skia, because a mock can't show a stray contour.
it("fills the same contour as one emitted verb by verb", async () => {
  // Expo's Jest preset installs a decoder without the UTF-16 CanvasKit needs.
  Object.assign(globalThis, { TextDecoder });
  const CanvasKit = await CanvasKitInit();
  const make = () => {
    const builder = new CanvasKit.PathBuilder();
    // CanvasKit spells the builder's bulk copy with an explicit extend flag.
    return Object.assign(builder, {
      addPath: ((add) => (path: unknown) => add.call(builder, path, false))(
        builder.addPath as unknown as (path: unknown, extend: boolean) => void,
      ),
    });
  };
  const pts = Array.from({ length: 120 }, (_, i) =>
    i % 2 ? 60 + Math.sin(i * 0.7) * 40 : i * 2,
  );
  const line = make();
  const fill = make();
  const linePath = buildLineFillPaths(
    line as unknown as SkPathBuilder, fill as unknown as SkPathBuilder,
    undefined, pts, [0, 60], makeSplineScratch(), false, 150, NaN, undefined, 0, 0,
  ) as unknown as { toSVGString(): string };

  const expected = make();
  expected.moveTo(pts[0], pts[1]);
  drawSpline(expected as never, pts, makeSplineScratch(), false, 0, 60);
  const expectedLine = expected.snapshot().toSVGString();
  expected.lineTo(pts[118], 150);
  expected.lineTo(pts[0], 150);
  expected.close();

  expect(linePath.toSVGString()).toBe(expectedLine);
  expect(fill.detach().toSVGString()).toBe(expected.detach().toSVGString());
  expect(expectedLine.length).toBeGreaterThan(1000);
});
