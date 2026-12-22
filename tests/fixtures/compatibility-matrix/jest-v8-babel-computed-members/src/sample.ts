export function makeCursor(items: number[]) {
  return {
    size: items.length,
    [Symbol.iterator](): Iterator<number> {
      if (items.length === 0) {
        return [][Symbol.iterator]();
      }
      return items.length > 1 ? items.slice(1)[Symbol.iterator]() : items[Symbol.iterator]();
    },
  };
}

export function makeLabel(prefix: string) {
  const key = "text";
  return {
    prefix,
    get [key](): string {
      return prefix.length > 0 ? `${prefix}:label` : "label";
    },
  };
}
