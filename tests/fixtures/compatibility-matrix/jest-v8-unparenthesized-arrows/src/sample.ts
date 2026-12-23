function fail(): void {
  throw new Error("stop");
}

export function bareAssigned(): number {
  const bareChild = x => x + 1;
  fail();
  return bareChild(1);
}

export function parenthesizedAssigned(): number {
  const parenthesizedChild = (x) => x + 1;
  fail();
  return parenthesizedChild(1);
}

export const bareReturned = () => x => {};

export const parenthesizedReturned = () => (x) => {};

export function bareInline(items: number[], flag: boolean): number[] {
  return flag ? items.map(x => x + 1) : [];
}

export function parenthesizedInline(items: number[], flag: boolean): number[] {
  return flag ? items.map((x) => x + 1) : [];
}

export function bareCalled(): number {
  const bareCalledChild = x => x + 1;
  return bareCalledChild(1);
}

export function parenthesizedCalled(): number {
  const parenthesizedCalledChild = (x) => x + 1;
  return parenthesizedCalledChild(1);
}
