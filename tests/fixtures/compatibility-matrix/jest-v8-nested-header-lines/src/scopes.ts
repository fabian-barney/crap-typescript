export function register(handlers: Map<string, (count: number) => number>): number {
  const untouched = (
    count: number,
  ): number => {
    if (count > 0) {
      return count;
    }
    return 0;
  };
  handlers.set("untouched", untouched);
  return handlers.size;
}

export function track(events: string[]): number {
  const onEvent = (
    event: string,
  ): void => {
    if (event.length > 0) {
      events.push(event);
    }
  };
  onEvent("start");
  return events.length;
}

export function pick(flag: boolean): number {
  const add = (
    left: number,
    right: number,
  ): number => left + right;
  if (flag) {
    return add(1, 2);
  }
  return 0;
}

export function format(values: number[]): string {
  function describe(
    value: number,
  ): string {
    return value > 0 ? "positive" : "other";
  }
  return values.join(",");
}

export function outer(): number {
  const inner = (
    options = {
      choose: (): number => {
        if (Date.now() < 0) {
          return 0;
        }
        return 1;
      },
    },
  ): number => options.choose();
  return inner();
}

export function label(flag: boolean): string {
  const handlers: Record<string, () => string> = {
    [flag ? "yes" : "no"](): string {
      return "handled";
    },
  };
  return Object.values(handlers)[0]!();
}
