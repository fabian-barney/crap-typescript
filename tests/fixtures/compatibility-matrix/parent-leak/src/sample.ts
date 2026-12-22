export function parentLeak(): { child: (value: number) => number } {
  return {
    child: (value: number) => {
      const doubled = value * 2;
      return doubled;
    },
  };
}
