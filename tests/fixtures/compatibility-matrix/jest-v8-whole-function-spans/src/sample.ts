export function topLevel(flag: boolean, scale = 2): number {
  if (flag) {
    return 1 * scale;
  }
  return 0;
}

export class Rules {
  constructor(private readonly base: number) {}

  risky(a: boolean, b: boolean): number {
    const pick = (value: number, offset = 1): number => value + offset;
    if (a) {
      return pick(this.base);
    }
    if (b) {
      return 2;
    }
    return 0;
  }

  handler = (input: string): string => input.trim();
}

export function outer(items: number[]): number[] {
  const inner = (x: number): number => {
    return x * 2;
  };
  return items.map(inner);
}

export function grade(score: number, bonus: boolean): string {
  if (score > 90) {
    return "A";
  }
  if (score > 75) {
    return "B";
  }
  if (bonus && score > 60) {
    return "C";
  }
  return "D";
}
