/** A reference line to compare the price with. `value` is `NaN` while it is dragged. */
export interface CrossLine {
  index: number;
  id: string | undefined;
  value: number;
}

export interface LineCross extends CrossLine {
  direction: "up" | "down";
}

/** The last price, and the side of each line it was on: 1 above, -1 below. */
export interface PriceCrossState {
  price: number;
  lines: (CrossLine & { side: number })[];
}

/**
 * The lines `price` crosses, coming from the last price in `state`, which it updates.
 *
 * A price exactly on a line keeps the side it came from, so moving through a line in
 * two steps is one crossing and turning back at it is none. A line that is new, or not
 * where it was at the last price, gets its side from that last price. No side is known
 * when they were equal: then the next price only picks one.
 */
export function crossLines(
  state: PriceCrossState,
  lines: CrossLine[],
  price: number,
): LineCross[] {
  "worklet";
  const crossed: LineCross[] = [];
  if (!Number.isFinite(price)) return crossed;
  const compared: PriceCrossState["lines"] = [];
  for (const line of lines) {
    const { index, id, value } = line;
    const last = state.lines.find(
      (known) => known.id === id && (id !== undefined || known.index === index),
    );
    const from = last?.value === value ? last.side : Math.sign(state.price - value);
    const to = Math.sign(price - value);
    if (from * to < 0) crossed.push({ ...line, direction: to > 0 ? "up" : "down" });
    compared.push({ ...line, side: to || from });
  }
  state.price = price;
  state.lines = compared;
  return crossed;
}
