export function isReusablePresentationChange(files: unknown): boolean;
export const fullWebSteps: string[];
export const fastVisualSteps: string[];
export function verifyReusablePRTree(sha: string, github: (path: string) => Promise<any>): Promise<{base:string;head:string;tree:string;pr:number;runId:number}>;
export function githubReader(request?: typeof fetch, token?: string): (path: string) => Promise<any>;
