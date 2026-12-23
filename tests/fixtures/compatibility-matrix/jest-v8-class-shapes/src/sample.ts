const KEY = "label";

export class Registry {
  private items: string[] = [];

  static {
    Registry.created = Date.now();
  }

  add(item: string): number {
    if (item.length === 0) {
      return -1;
    }
    this.items.push(item);
    return this.items.length;
  }

  [KEY](): string {
    return this.items.length > 0 ? this.items.join(",") : "none";
  }

  *[Symbol.iterator](): Iterator<string> {
    yield* this.items;
  }

  readonly tag = "registry";
  static created = 0;
}

export function retry(
  attempts: number,
  options = { shouldRetry: (error: unknown): boolean => (error instanceof Error ? error.message !== "fatal" : true) },
): number {
  let left = attempts;
  while (left > 0 && options.shouldRetry(new Error("transient"))) {
    left -= 1;
  }
  return left;
}
