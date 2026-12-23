export function route(flag: boolean): number {
  const pick = (value: number) => value > 0 ? 1 : 0; const mode = 2;
  return flag ? pick(mode) : 0;
}
