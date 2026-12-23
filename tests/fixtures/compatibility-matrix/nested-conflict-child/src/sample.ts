export function outer(items: string[]): number {
  const inner = (item: string): number => {
    const match = (other: string): boolean => other === item;
    return items.filter(match).length > 0 ? 1 : 0;
  };
  return items.map(inner).length;
}
