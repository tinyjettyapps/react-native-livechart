import { crossLines, type CrossLine, type PriceCrossState } from "../../src/math/priceCross";

const line = (value: number, id?: string, index = 0): CrossLine => ({ index, id, value });

/** Which lines each price crosses, after the first price. */
function follow(prices: number[], lines: CrossLine[] | ((step: number) => CrossLine[])) {
  const state: PriceCrossState = { price: NaN, lines: [] };
  const at = (step: number) => (typeof lines === "function" ? lines(step) : lines);
  return prices
    .map((price, step) => crossLines(state, at(step), price).map(({ value, direction }) => `${direction} ${value}`).join())
    .slice(1);
}

describe("crossLines", () => {
  it.each<[string, number[], string[]]>([
    ["jumps over it", [99, 101], ["up 100"]],
    ["jumps back", [99, 101, 98], ["up 100", "down 100"]],
    ["passes through it", [99, 100, 101], ["", "up 100"]],
    ["rests on it on the way down", [101, 100, 100, 99], ["", "", "down 100"]],
    ["touches it and turns back", [99, 100, 99, 101], ["", "", "up 100"]],
    ["starts on it", [100, 101, 99], ["", "down 100"]],
    ["is missing for a while", [99, NaN, 101, Infinity, 99, -Infinity, 98], ["", "up 100", "", "down 100", "", ""]],
    ["is not known at first", [NaN, 101, 99], ["", "down 100"]],
    ["stays on one side", [101, 105, 100.01], ["", ""]],
  ])("counts a price that %s", (_, prices, expected) => {
    expect(follow(prices, [line(100)])).toEqual(expected);
  });

  it("reports every line one price crosses", () => {
    expect(follow([99, 103], [line(100, "a", 0), line(110, "b", 1), line(102, "c", 2)])).toEqual(["up 100,up 102"]);
  });

  it("compares a line that moved with the last price, not with its old side", () => {
    // 103 is above 100 and below 105: moving there is no crossing, the next price is.
    expect(follow([99, 103, 106], (step) => [line(step < 2 ? 100 : 105)])).toEqual(["up 100", "up 105"]);
    expect(follow([99, 99.5, 97], (step) => [line(step < 1 ? 100 : 98)])).toEqual(["", "down 98"]);
    expect(follow([99, 101], (step) => [line(step < 1 ? 100 : 98)])).toEqual([""]);
  });

  it("compares a new line with the last price", () => {
    expect(follow([99, 99.5, 101, 99], (step) => (step < 2 ? [] : [line(100)]))).toEqual(["", "up 100", "down 100"]);
    expect(follow([100, 101, 99], (step) => (step < 1 ? [] : [line(100)]))).toEqual(["", "down 100"]);
  });

  it("knows a line by its id when the list is reordered while the price rests on it", () => {
    const lines = [line(100, "a", 0), line(50, "b", 1)];
    const reordered = [line(50, "b", 0), line(100, "a", 1)];
    expect(follow([99, 100, 101], (step) => (step < 2 ? lines : reordered))).toEqual(["", "up 100"]);
  });

  it("never fires for a line that is nowhere, and picks up once it is somewhere", () => {
    expect(follow([99, 101, 99], [line(NaN)])).toEqual(["", ""]);
    expect(follow([99, 101, 99], [line(Infinity)])).toEqual(["", ""]);
    // Moved away and back: the crossing in between is not made up for.
    expect(follow([99, 101, 102, 99], (step) => [line(step === 1 ? NaN : 100)])).toEqual(["", "", "down 100"]);
  });
});
