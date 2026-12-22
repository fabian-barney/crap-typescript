export function parseCount(text: string): number {
  try {
    const value = Number.parseInt(text, 10); return value;
  } catch {
    return 0;
  }
}
