export function run(task: () => string): string {
  return task();
}

export const checks = { check: (input: string) => run(() => input.trim()).length > 10 && input.startsWith("a") || input.endsWith("z") ? 1 : 0 };
