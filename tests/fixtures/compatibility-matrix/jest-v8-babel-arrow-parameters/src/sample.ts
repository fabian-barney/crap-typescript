function fail() {
  throw new Error("stop");
}

export function bareAssigned() {
  const bareChild = x => x + 1;
  fail();
  return bareChild(1);
}

export function parenthesizedAssigned() {
  const parenthesizedChild = (x) => x + 1;
  fail();
  return parenthesizedChild(1);
}

export const bareReturned = () => x => {};

export const parenthesizedReturned = () => (x) => {};

export function bareInline(items, flag) {
  return flag ? items.map(x => x + 1) : [];
}

export function parenthesizedInline(items, flag) {
  return flag ? items.map((x) => x + 1) : [];
}

export function bareCalled() {
  const bareCalledChild = x => x + 1;
  return bareCalledChild(1);
}

export function parenthesizedCalled() {
  const parenthesizedCalledChild = (x) => x + 1;
  return parenthesizedCalledChild(1);
}
