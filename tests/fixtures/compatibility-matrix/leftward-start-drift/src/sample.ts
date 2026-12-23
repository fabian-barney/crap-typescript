export function chooser(flag: boolean): number {
  const pick = flag ? 1 : 2; const scale = (value: number): number => {
    return value * pick;
  };
  return scale(3);
}
