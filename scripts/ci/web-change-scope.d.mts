export function webScope(paths: string[]): { deploy: boolean; qualify: boolean };
export function changedPaths(base: string, head: string): string[];
export function shouldSkipVercel(
  context: { branch?: string; base: string; head: string },
  pathsBetween?: typeof changedPaths,
): boolean;
