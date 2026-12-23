export function retry(action: () => number, attempts: number): number {
  return attempts > 1 ? action() : 0;
}

export const loaders = { load: (key: string) => retry(() => { return key.length; }, key ? 1 : 2) };
