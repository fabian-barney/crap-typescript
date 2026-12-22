export const outerFn = (flag: boolean) => { const innerFn = (value: number) => value > 0 ? 1 : 0; return flag ? innerFn(1) : 0; };
