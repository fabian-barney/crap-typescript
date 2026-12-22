export function classify(value: number, labels: string[]): string {
  const names = labels.map((label, index = 0) => `${index}:${label}`);
  if (value < 0) {
    return "negative";
  }
  if (value === 0) {
    return "zero";
  }
  if (value < 10) {
    return "small";
  }
  if (value < 100) {
    return "medium";
  }
  return names.length > 0 ? "large" : "none";
}
