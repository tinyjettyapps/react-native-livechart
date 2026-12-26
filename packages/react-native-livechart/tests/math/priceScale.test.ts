import {
  boundLogRange,
  easeLogBound,
  fitLogRange,
  formatIndexed,
  formatPercent,
  fractionToPrice,
  priceToFraction,
  slideRange,
  slideToShow,
  scaleRange,
  toAxisUnits,
} from "../../src/math/priceScale";

describe("price ↔ axis position", () => {
  it("gives equal percentage moves equal height on a log axis", () => {
    const y = (price: number) => priceToFraction(price, 10, 1000, true);
    expect(y(1000)).toBeCloseTo(0);
    expect(y(10)).toBeCloseTo(1);
    expect(y(100)).toBeCloseTo(0.5);
    expect(y(10) - y(20)).toBeCloseTo(y(400) - y(800));
  });

  it.each([true, false])("round-trips prices (log: %s)", (isLog) => {
    for (const price of [0.0003, 0.5, 12, 999]) {
      const fraction = priceToFraction(price, 0.0001, 1000, isLog);
      expect(fractionToPrice(fraction, 0.0001, 1000, isLog) / price).toBeCloseTo(1, 6);
    }
  });

  it("falls back to a linear axis when the range reaches zero", () => {
    for (const min of [0, -5]) {
      for (const price of [-3, 0, 7]) {
        expect(priceToFraction(price, min, 10, true)).toBe(priceToFraction(price, min, 10, false));
      }
    }
  });

  it("keeps a price of zero or below finite, under the plot", () => {
    for (const price of [0, -1]) {
      const fraction = priceToFraction(price, 10, 100, true);
      expect(Number.isFinite(fraction)).toBe(true);
      expect(fraction).toBeGreaterThan(1);
    }
  });
});

describe("log range fitting", () => {
  it("leaves the same room above and below the data", () => {
    const { min, max } = fitLogRange(10, 1000, false, undefined, undefined, 1);
    expect(priceToFraction(1000, min, max, true)).toBeCloseTo(1 - priceToFraction(10, min, max, true));
    expect(min).toBeGreaterThan(0);
  });

  it("never reaches zero, however wide the margin or zoom", () => {
    for (const scale of [1, 5, 40]) {
      const { min, max } = fitLogRange(0.0001, 5000, false, undefined, undefined, scale);
      expect(min).toBeGreaterThan(0);
      expect(max).toBeGreaterThan(5000);
    }
  });

  it("gives a flat price a range around it", () => {
    const { min, max } = fitLogRange(50, 50, false, undefined, undefined, 1);
    expect(min).toBeLessThan(50);
    expect(max).toBeGreaterThan(50);
    expect(priceToFraction(50, min, max, true)).toBeCloseTo(0.5);
  });

  it("honours minRange and maxValue", () => {
    const wide = fitLogRange(9, 10, false, 100, undefined, 1);
    expect(wide.max - wide.min).toBeCloseTo(100);
    expect(wide.min).toBeGreaterThan(0);
    expect(fitLogRange(10, 95, false, undefined, 100, 1).max).toBe(100);
    expect(boundLogRange(50, 400, undefined, 200)).toEqual({ min: 25, max: 200 });
  });

  it("scales by ratio about the middle", () => {
    const [min, max] = scaleRange(10, 1000, 2, true);
    expect(min).toBeCloseTo(1);
    expect(max).toBeCloseTo(10000);
    expect(scaleRange(10, 20, 2, false)).toEqual([5, 25]);
  });

  it("eases a bound by ratio and lands on it exactly", () => {
    let bound = 1000;
    for (let i = 0; i < 400; i++) {
      const next = easeLogBound(bound, 10, 0.08, 16.67, 0.01);
      expect(next).toBeLessThanOrEqual(bound);
      expect(next).toBeGreaterThan(0);
      bound = next;
    }
    expect(bound).toBe(10);
    // A previous linear range may have started at zero.
    expect(easeLogBound(0, 10, 0.08, 16.67, 0.01)).toBe(10);
  });
});

describe("sliding a range to a price", () => {
  it("moves just far enough, and not at all for a price in view", () => {
    expect(slideToShow(0.5, 0, 0.1)).toBe(0);
    expect(slideToShow(0.5, 0.3, 0.1)).toBe(0.3);
    expect(slideToShow(-0.4, 0, 0.1)).toBeCloseTo(-0.5);
    expect(slideToShow(1.4, 0, 0.1)).toBeCloseTo(0.5);
  });

  it("keeps the range's height", () => {
    expect(slideRange(10, 20, 0)).toEqual([10, 20]);
    expect(slideRange(10, 20, -0.5)).toEqual([15, 25]);
    expect(slideRange(10, 20, 0.5)).toEqual([5, 15]);
  });

  it("keeps a log range's ratio, and puts the price at the margin", () => {
    const slide = slideToShow(priceToFraction(1000, 10, 100, true), 0, 0.1);
    const [min, max] = slideRange(10, 100, slide, true);
    expect(max / min).toBeCloseTo(10);
    expect(priceToFraction(1000, min, max, true)).toBeCloseTo(0.1);
  });
});

describe("percentage and indexed units", () => {
  it("measures from the reference price", () => {
    expect(toAxisUnits(110, 100, "percentage")).toBeCloseTo(10);
    expect(toAxisUnits(110, 100, "indexedTo100")).toBeCloseTo(110);
    expect(toAxisUnits(-90, -100, "percentage")).toBeCloseTo(10);
    expect(toAxisUnits(110, 100, "linear")).toBe(110);
    expect(toAxisUnits(110, 0, "percentage")).toBe(110);
    expect(toAxisUnits(110, NaN, "percentage")).toBe(110);
  });

  it("formats with as many decimals as the grid needs", () => {
    expect(formatPercent(1.254)).toBe("+1.25%");
    expect(formatPercent(-0.001)).toBe("0.00%");
    expect(formatPercent(5, 5)).toBe("+5%");
    expect(formatPercent(-2.5, 2.5)).toBe("-2.5%");
    expect(formatPercent(0.05, 0.05)).toBe("+0.05%");
    expect(formatPercent(0, 0.05)).toBe("0.00%");
    expect(formatIndexed(102.5, 2.5)).toBe("102.5");
    expect(formatIndexed(102.456)).toBe("102.46");
  });
});
