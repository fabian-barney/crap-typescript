export function pickBoth(a: boolean, b: boolean): number {
  const left = a ? 1 : 0; const right = b ? 1 : 0;
  return left + right;
}
