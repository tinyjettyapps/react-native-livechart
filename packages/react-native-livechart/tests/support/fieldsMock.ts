import { useRef } from "react";

/** `useFields` whose fields are worked out on read, for tests that run no mappers. */
export const fieldsMock = {
  useFields: (source: { get: () => Record<string, unknown> }, keys: readonly string[]) => {
    const latest = useRef(source);
    latest.current = source;
    return useRef(Object.fromEntries(keys.map((key) => {
      let written: { value: unknown } | undefined;
      const get = () => (written ? written.value : latest.current.get()[key]);
      const set = (value: unknown) => { written = { value }; };
      return [key, { get, set, get value() { return get(); }, set value(value) { set(value); } }];
    }))).current;
  },
};
