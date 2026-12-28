import { useCallback, useMemo, useState, type ReactElement } from "react";
import { customValues, type CustomFormula } from "../math/customIndicator";
import type { IndicatorMemory } from "../math/indicators";
import type {
  CustomIndicatorOptions,
  CustomIndicatorPanel,
  CustomIndicatorParams,
  CustomIndicatorProps,
  IndicatorBarsProps,
  IndicatorInput,
  IndicatorLineStyle,
  IndicatorPanelProps,
  IndicatorPrice,
} from "../types";
import { CalculatedLine, SeriesPrices } from "./Indicator";
import { CalculatedBars, IndicatorPanel } from "./IndicatorPanel";

type Params = CustomIndicatorParams;
type Options = Omit<
  CustomIndicatorOptions<Params, Record<string, IndicatorInput>, "line" | "bars", boolean | CustomIndicatorPanel>,
  "value"
> &
  Pick<CustomFormula<Params>, "value">;
type StyleProps = Omit<IndicatorLineStyle & IndicatorBarsProps, "compute">;

/** `defaults`, with those of `props` that are set in their place. */
function withDefaults<T extends object>(defaults: T, props: Partial<T>): T {
  const result = { ...defaults };
  for (const name in props) if (props[name] !== undefined) result[name] = props[name];
  return result;
}

/**
 * Makes an indicator from the formula for one of its values: a component for inside
 * `LiveChart` or `LiveChartSeries`, with `params` as props next to the usual ones. A
 * price costs one value, however long the history is. Call it outside your components.
 *
 * @example
 * const Highest = createIndicator({
 *   params: { period: 10 },
 *   label: ({ period }) => `High ${period}`,
 *   lookback: ({ period }) => period - 1,
 *   value: (prices, i, { period }) => {
 *     "worklet";
 *     let high = prices[i].high;
 *     for (let j = Math.max(0, i - period + 1); j < i; j++) high = Math.max(high, prices[j].high);
 *     return high;
 *   },
 * });
 *
 * <LiveChart data={data} value={value}>
 *   <Highest period={20} color="#14b8a6" />
 * </LiveChart>
 */
export function createIndicator<
  P extends CustomIndicatorParams = Record<never, never>,
  I extends Record<string, IndicatorInput> = Record<never, never>,
  T extends "line" | "bars" = "line",
  Panel extends boolean | CustomIndicatorPanel = false,
>(options: CustomIndicatorOptions<P, I, T, Panel>): (props: CustomIndicatorProps<P, T, Panel>) => ReactElement {
  // The types that an app sees are checked where it calls this.
  const untyped = options as unknown as Options;
  return function AppIndicator(props) {
    return <CustomIndicator options={untyped} props={props} />;
  };
}

function CustomIndicator({ options, props }: { options: Options; props: object }) {
  const { params: defaults = {}, label, lookback = Infinity, inputs, value, type, panel } = options;
  const own: Params = {};
  const others: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(props)) (key in defaults ? own : others)[key] = prop;

  // The same object until one of them has another value, as a new one calculates everything again.
  const next = withDefaults(defaults, own);
  const [last, setLast] = useState(next);
  const isSame = Object.keys(defaults).every((key) => Object.is(last[key], next[key]));
  if (!isSame) setLast(next);
  const params = isSame ? last : next;

  const formula = useMemo(() => {
    const earlier = typeof lookback === "function" ? lookback(params) : lookback;
    return { value, params, lookback: Math.max(0, Math.ceil(earlier)), inputs: inputs?.(params) ?? {} };
  }, [value, params, lookback, inputs]);
  const compute = useCallback(
    (prices: IndicatorPrice[], memory: IndicatorMemory = {}) => {
      "worklet";
      return customValues(prices, formula, memory);
    },
    [formula],
  );

  const {
    seriesId, label: name = typeof label === "function" ? label(params) : label,
    position, height, formatValue, resizable, onResize, guides, min, max, ...style
  } = others as StyleProps & Omit<IndicatorPanelProps, "children">;
  const Values = type === "bars" ? CalculatedBars : CalculatedLine;
  const drawn = <Values {...style} label={name} compute={compute} isBuiltIn />;
  if (!panel) return <SeriesPrices seriesId={seriesId}>{drawn}</SeriesPrices>;
  const layout = withDefaults<Partial<IndicatorPanelProps>>(panel === true ? {} : panel, {
    position, height, formatValue, resizable, onResize, guides, min, max,
  });
  return (
    <IndicatorPanel {...layout} label={name} seriesId={seriesId}>
      {drawn}
    </IndicatorPanel>
  );
}
