/** Whether two lists hold equal items, compared one level deep. */
export function hasSameItems<T extends object>(a: readonly T[], b: readonly T[]): boolean {
  "worklet";
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    for (const key in right) if (!Object.is(left[key], right[key])) return false;
    for (const key in left) if (!(key in right)) return false;
  }
  return true;
}
