export const projectId: string;
export function isSha(value: unknown): value is string;
export function isDeploymentId(value: unknown): value is string;
export function vercelClient(settings: { token?: string; teamId?: string; request?: typeof fetch }): (
  path: string, options?: { query?: Record<string, string>; body?: object },
) => Promise<unknown>;
export function readPublishedProduction(vercel: ReturnType<typeof vercelClient>): Promise<{ id: string; sha: string }>;
