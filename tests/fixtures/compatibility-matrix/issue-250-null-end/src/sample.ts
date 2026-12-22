export function schedule(task: () => void, priority: string): string {
  task();
  return priority;
}

export function register(handlers: { onSave: (id: number) => string }): string {
  return handlers.onSave(7);
}

export function wire(store: (id: number) => void): string {
  return register({
    onSave: (id) => schedule(() => store(id), id > 0 ? "high" : "low"),
  });
}
