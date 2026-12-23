export function unusedDefault(): number[] {
  return [2].map((x = 1) => x + 1);
}

export function unusedDestructuredDefault(): number[] {
  return [{ x: 2 }].map(({ x = 1 }) => x + 1);
}

export function restParameter(): number[] {
  return [2].map((...values) => values.length);
}

export function plainParameter(flag: boolean): number[] {
  return flag ? [2].map((x) => x + 1) : [];
}

export function bareParameter(flag: boolean): number[] {
  return flag ? [2].map(x => x + 1) : [];
}
