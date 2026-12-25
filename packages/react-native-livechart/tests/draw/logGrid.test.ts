import { computeGridEntries, logGridMarks } from "../../src/draw/grid";

const prices = (min: number, max: number, height = 300, minGap = 36) =>
  logGridMarks(min, max, height / Math.log(max / min), minGap).map((mark) => mark.price);

describe("logGridMarks", () => {
  it("shows round prices whose step grows with the price", () => {
    expect(prices(9, 250)).toEqual([10, 20, 50, 100, 200]);
    expect(prices(0.8, 1.6e6)).toEqual([1, 10, 100, 1000, 10000, 100000, 1000000]);
  });

  it("keeps labels apart and covers the axis at any range", () => {
    for (const min of [0.00002, 0.7, 11, 97_000]) {
      for (const ratio of [1.001, 1.02, 1.5, 4, 30, 900, 1e6, 1e12]) {
        const max = min * ratio;
        const pxPerRatio = 300 / Math.log(ratio);
        const marks = prices(min, max);
        expect({ min, ratio, count: Math.min(marks.length, 2) }).toEqual({ min, ratio, count: 2 });
        for (let i = 1; i < marks.length; i++) {
          const gap = Math.log(marks[i] / marks[i - 1]) * pxPerRatio;
          expect(gap).toBeGreaterThanOrEqual(36 - 0.01);
          expect(gap).toBeLessThan(36 * 3.4);
        }
      }
    }
  });

  it("keeps the labels in view when the range moves", () => {
    const pxPerRatio = 300 / Math.log(20);
    const before = logGridMarks(10, 200, pxPerRatio, 36).map((mark) => mark.price);
    const after = logGridMarks(11, 220, pxPerRatio, 36).map((mark) => mark.price);
    expect(after).toEqual(before.filter((price) => price >= 11));
  });
});

describe("computeGridEntries on a log axis", () => {
  const settle = (min: number, max: number, count = 0) => {
    const alphas: Record<number, number> = {};
    let interval = 0;
    let entries: ReturnType<typeof computeGridEntries>["entries"] = [];
    for (let i = 0; i < 200; i++) {
      const result = computeGridEntries(
        min, max, 340, 20, 20, interval, alphas, (v, step) => `${v}/${step}`, 16.67, 36, undefined, count, 1, true,
      );
      ({ entries, interval } = result);
    }
    return entries.sort((a, b) => a.y - b.y);
  };

  it("places each label at its price and passes on the local spacing", () => {
    const entries = settle(10, 1000);
    const middle = entries.find((entry) => entry.label.startsWith("100/"));
    expect(middle?.y).toBeCloseTo(170);
    expect(middle?.label).toBe("100/100");
  });

  it("spaces a fixed number of labels evenly, by ratio", () => {
    const entries = settle(10, 1000, 3);
    expect(entries.map((entry) => entry.y)).toEqual([20, 170, 320]);
    expect(entries.map((entry) => Math.round(parseFloat(entry.label)))).toEqual([1000, 100, 10]);
  });

  it("uses the linear grid when the range reaches zero", () => {
    const labels = settle(0, 100).map((entry) => entry.label);
    expect(labels).toContain("40/10");
  });
});
