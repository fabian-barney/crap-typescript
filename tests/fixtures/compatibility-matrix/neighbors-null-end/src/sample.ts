export function build(flag: boolean): number {
  const pair = { first: (value: number) => value + 1, second: (value: number) => value > 0 ? value : 0 }; return flag ? pair.first(1) : pair.second(-1);
}
