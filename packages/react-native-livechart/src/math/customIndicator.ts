import type { IndicatorInput, IndicatorPrice, IndicatorValue } from "../types";
import {
  averageTrueRange,
  exponentialAverage,
  relativeStrength,
  simpleAverage,
  type IndicatorMemory,
} from "./indicators";

/**
 * The average of the last `period` prices, for the `inputs` of `createIndicator`. The same
 * values as `MovingAverage`; `null` for the first `period - 1` prices.
 */
export const sma = (period: number): IndicatorInput => ({ type: "sma", period });
/**
 * The average that weighs recent prices more, for the `inputs` of `createIndicator`. The same
 * values as an exponential `MovingAverage`; `null` for the first `period - 1` prices.
 */
export const ema = (period: number): IndicatorInput => ({ type: "ema", period });
/**
 * The relative strength index, from 0 to 100, for the `inputs` of `createIndicator`. The same
 * values as `Rsi`; `null` for the first `period` prices.
 */
export const rsi = (period: number): IndicatorInput => ({ type: "rsi", period });
/**
 * The average true range, for the `inputs` of `createIndicator`. The same values as `Atr`;
 * `null` for the first `period - 1` prices.
 */
export const atr = (period: number): IndicatorInput => ({ type: "atr", period });

type Inputs<T> = Record<string, T>;

/** What `createIndicator` was given, worked out for one set of parameters. */
export interface CustomFormula<P> {
  value: (prices: IndicatorPrice[], i: number, params: P, inputs: Inputs<IndicatorValue[]>) => IndicatorValue;
  params: P;
  /** How many earlier prices a value reads. `Infinity` when unknown. */
  lookback: number;
  inputs: Inputs<IndicatorInput>;
}

function inputValues({ type, period }: IndicatorInput, prices: IndicatorPrice[], memory: IndicatorMemory): IndicatorValue[] {
  "worklet";
  if (type === "sma") return simpleAverage(prices, period, memory);
  if (type === "ema") return exponentialAverage(prices, period, memory);
  if (type === "rsi") return relativeStrength(prices, period, memory);
  return averageTrueRange(prices, period, memory);
}

/**
 * The values of an indicator made with `createIndicator`. Works out those of new prices
 * and, when the first price is another one, those in front that can tell.
 */
export function customValues<P>(
  prices: IndicatorPrice[],
  { value, params, lookback, inputs }: CustomFormula<P>,
  memory: IndicatorMemory,
): IndicatorValue[] {
  "worklet";
  const { values = [], same = 0, front, inputs: known = {} } = memory;
  const count = prices.length;
  const read: Inputs<IndicatorValue[]> = {};
  // Up to here a value can read a price or an input that is not the one it has seen.
  let changed = front ?? 0;
  for (const name in inputs) {
    const own = (known[name] ??= {});
    read[name] = inputValues(inputs[name], prices, own);
    changed = Math.max(changed, own.changed!);
  }
  changed = front === undefined ? 0 : Math.min(count, changed + lookback);
  for (let i = 0; i < changed; i++) values[i] = value(prices, i, params, read);
  for (let i = Math.max(same, changed); i < count; i++) values[i] = value(prices, i, params, read);
  values.length = count;
  memory.values = values;
  memory.inputs = known;
  memory.changed = changed;
  return values;
}
