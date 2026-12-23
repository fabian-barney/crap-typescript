import { inspect } from "node:util";

export class Money {
  constructor(private readonly cents: number) {}

  format(): string {
    return `${(this.cents / 100).toFixed(2)} EUR`;
  }

  [inspect.custom](
    depth: number,
  ): string {
    if (depth < 0) {
      return "[Money]";
    }
    return depth > 2 ? "Money" : this.format();
  }

  private untouched = (
    count: number,
  ): number => {
    if (count > 0) {
      return count;
    }
    return 0;
  };
}

export const tools = {
  scale: (value: number, factor: number): number => {
    return factor > 0 ? value * factor : value;
  },
};
