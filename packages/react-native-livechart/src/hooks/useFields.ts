import { useEffect, useState } from "react";
import {
  makeMutable,
  startMapper,
  stopMapper,
  type SharedValue,
} from "react-native-reanimated";

type Fields<T, K extends keyof T> = { [P in K]: SharedValue<T[P]> };

/**
 * One SharedValue per listed field of `source`, for props that Skia binds one by
 * one. A `useDerivedValue` per field costs a mapper run each every frame; this
 * runs one, and a field that kept its value notifies nobody. `keys` and `start` are
 * read on the first render only; pass `start` where the first value is known, as
 * reading `source` there waits for the UI thread.
 */
export function useFields<T extends object, K extends keyof T & string>(
  source: SharedValue<T>,
  keys: readonly K[],
  start?: T,
): Fields<T, K> {
  const [fields] = useState(() => {
    const initial = start ?? source.get();
    const out = {} as Fields<T, K>;
    for (const key of keys) out[key] = makeMutable(initial[key]);
    return out;
  });
  useEffect(() => {
    const names = Object.keys(fields) as K[];
    const mapperId = startMapper(
      () => {
        "worklet";
        const value = source.get();
        for (let i = 0; i < names.length; i++) {
          fields[names[i]].set(value[names[i]]);
        }
      },
      [source],
      Object.values(fields) as SharedValue[],
    );
    return () => stopMapper(mapperId);
  }, [source, fields]);
  return fields;
}
