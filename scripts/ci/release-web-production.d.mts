type Payload = { runId: number; deploymentId?: string; fromDeploymentId?: string; previousRequestAt?: number; refreshFrom?: string; refreshRequestId?: number };
type Intent = { id: number; sha: string; closed?: boolean; payload?: Payload };
type Deployment = {
  id: string; readyState: string; readySubstate?: string; checksState?: string;
  checksConclusion?: string; meta?: { monitoriaReleaseIntent?: string };
};
type Source = { id: string; sha: string };
type AliasRequest = { type: string; jobStatus: string; toDeploymentId: string; fromDeploymentId: string; requestedAt: number };
type CheckRun = { deploymentId: string; projectId?: string; status: string; conclusion?: string };
type ReleaseIO = {
  verify(sha: string, runId: number): Promise<unknown>;
  assertStagingOnly(): Promise<unknown>;
  checkRuns(id: string): Promise<CheckRun[]>;
  lastAliasRequest(): Promise<AliasRequest | null>;
  live(): Promise<Source>;
  hasDeployableChanges(base: string, sha: string): boolean;
  lastIntent(task: string, sha?: string): Promise<Intent | null>;
  open(task: string, sha: string, payload: Payload): Promise<Intent>;
  close(intent: Intent, state: "success" | "failure"): Promise<unknown>;
  candidates(sha: string): Promise<Deployment[]>;
  stage(sha: string, intentId: number, replacesFailedBuild: boolean): Promise<string>;
  deployment(id: string, sha: string): Promise<Deployment>;
  promote(id: string): Promise<unknown>;
  waitUntil(read: () => Promise<boolean>): Promise<unknown>;
};
export function releaseProduction(sha: string, runId: number, io: ReleaseIO, refresh?: { expectedLiveId: string; requestId: number }): Promise<"unchanged" | "published">;
export function productionReleaseServices(env: Record<string, string | undefined>, request?: typeof fetch): ReleaseIO;

