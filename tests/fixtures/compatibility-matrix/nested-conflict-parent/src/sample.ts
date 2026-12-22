export function parent(values: number[]): number {
  const child = (value: number): number => {
    if (value > 0) {
      return value;
    }
    return 0;
  };
  return values.map(child).length;
}
