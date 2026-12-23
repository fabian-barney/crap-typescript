// Grüße aus Köln — äöü ß € 🚀
export function decorate(label: string): string {
  /* 🚀 Ünïcödé 😀 */ const prefix = "✨"; return `${prefix}${label}`;
}

export function apply(render: () => string, suffix: string): string {
  return render() + suffix;
}

export const shout = { loud: (text: string) => apply(() => `${text}🔥`, text.length > 2 ? "!" : "?") };

export function total(values: number[]): number {
  return values
    .filter((value) => value > 0)
    .reduce((sum, value) => sum + value, 0);
}
