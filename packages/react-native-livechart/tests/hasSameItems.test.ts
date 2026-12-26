import { hasSameItems } from "../src/lib/hasSameItems";

const tick = (x: number, label: string) => ({ x, label });

it("compares what lists hold, not which lists they are", () => {
  const shared = tick(1, "a");
  expect(hasSameItems([shared], [shared])).toBe(true);
  expect(hasSameItems([tick(1, "a"), tick(2, "b")], [tick(1, "a"), tick(2, "b")])).toBe(true);
  expect(hasSameItems([], [])).toBe(true);
});

it("notices a different length, value or set of fields", () => {
  expect(hasSameItems([tick(1, "a")], [])).toBe(false);
  expect(hasSameItems([tick(1, "a")], [tick(1.5, "a")])).toBe(false);
  expect(hasSameItems<object>([{ x: 1 }], [{ x: 1, y: 2 }])).toBe(false);
  expect(hasSameItems<object>([{ x: 1, y: 2 }], [{ x: 1 }])).toBe(false);
});
