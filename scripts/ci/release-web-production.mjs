import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { changedPaths, webScope } from "./web-change-scope.mjs";
import { verifyProductionQualification } from "./verify-web-qualification.mjs";
import {
  isDeploymentId, isSha, productionSource, projectId, readDeployment, readPublishedProduction, vercelClient,
} from "./vercel-production.mjs";

const stage = "monitoria-web-stage";
const configStage = "monitoria-web-stage-config";
const promotion = "monitoria-web-promote";
const terminal = new Set(["ERROR", "CANCELED", "DELETED"]);
const promotionActive = request => ["pending", "in-progress"].includes(request?.jobStatus);
const qualificationContext = "monitoria/web-production-sha";

async function readyToPromote(candidate, io) {
  if (candidate.readyState !== "READY" || candidate.readySubstate !== "STAGED") return false;
  const runs = await io.checkRuns(candidate.id);
  if (!Array.isArray(runs) || runs.some(run => run?.deploymentId !== candidate.id
      || (run.projectId != null && run.projectId !== projectId)
      || !["queued", "running", "completed"].includes(run.status))) {
    throw Error("Vercel returned an invalid or mismatched deployment check list");
  }
  if (runs.some(run => run.status === "completed" && run.conclusion !== "succeeded"
      || run.conclusion != null && run.conclusion !== "succeeded")) {
    throw Error("A Vercel deployment check failed or was not successful");
  }
  const allSucceeded = runs.every(run => run.status === "completed" && run.conclusion === "succeeded");
  const aggregateSucceeded = candidate.checksState === "completed" && candidate.checksConclusion === "succeeded";
  if (allSucceeded && aggregateSucceeded) return true;
  // Vercel only attaches native Deployment Checks with automatic domain
  // assignment enabled. In our explicitly staged mode, a successful empty
  // list and no aggregate checks are the supported no-run state, NOT success
  // for any Vercel check. The independent GitHub gate remains mandatory.
  const noRuns = runs.length === 0 && candidate.checksState == null && candidate.checksConclusion == null;
  if (noRuns) {
    console.log(`Vercel ${candidate.id}: READY/STAGED, zero check runs; exact GitHub qualification still required`);
    return true;
  }
  console.log(`Vercel ${candidate.id}: awaiting checks (count=${runs.length}, state=${candidate.checksState ?? "absent"}, conclusion=${candidate.checksConclusion ?? "absent"})`);
  return false;
}

function promotionFailed(intent, live, request) {
  return request?.type === "promote" && ["failed", "skipped"].includes(request.jobStatus)
    && request.toDeploymentId === intent.payload.deploymentId
    && request.fromDeploymentId === intent.payload.fromDeploymentId
    && request.requestedAt > intent.payload.previousRequestAt
    && live?.id === intent.payload.fromDeploymentId;
}

// GitHub serializes this coordinator. Its journal also survives runner loss,
// cancellation and an ambiguous response from Vercel.
export async function releaseProduction(sha, runId, io, refresh) {
  if (refresh !== undefined && (!isDeploymentId(refresh?.expectedLiveId)
      || !Number.isSafeInteger(refresh?.requestId) || refresh.requestId <= 0)) {
    throw Error("Invalid explicitly authorized config-only release request");
  }
  await io.verify(sha, runId);
  await io.assertStagingOnly();
  const live = await io.live();
  const request = await io.lastAliasRequest();
  const pending = await io.lastIntent(promotion);
  if (pending && !pending.closed) {
    if (live.id === pending.payload?.deploymentId && live.sha === pending.sha) {
      await io.close(pending, "success");
    } else if (promotionFailed(pending, live, request)) {
      await io.close(pending, "failure");
    } else {
      throw Error("A prior production promotion is unresolved");
    }
  }
  if (promotionActive(request)) throw Error("Vercel reports an active production promotion");
  // A normal qualification completion must never initiate a config-only refresh.
  // Manual requests bind the exact currently published deployment AND SHA.
  if (refresh) {
    if (live.sha !== sha || live.id !== refresh.expectedLiveId) {
      // Rerunning the same manual request after successful promotion must be
      // harmless, even when the successful response was lost.
      if (live.sha === sha && pending?.sha === sha
          && pending.payload?.deploymentId === live.id
          && pending.payload?.fromDeploymentId === refresh.expectedLiveId
          && pending.payload?.refreshRequestId === refresh.requestId) return "unchanged";
      throw Error("Config-only release requires the exact expected published SHA and deployment");
    }
    const normalIntent = await io.lastIntent(stage, sha);
    if (normalIntent && !normalIntent.closed) throw Error("A prior normal stage request is unresolved");
  } else if (live.sha === sha || !io.hasDeployableChanges(live.sha, sha)) return "unchanged";

  const stageTask = refresh ? configStage : stage;
  const stageIntent = await io.lastIntent(stageTask, sha);
  const candidates = await io.candidates(sha);
  if (refresh && candidates.filter(item => item.id === live.id
      && item.readyState === "READY" && item.readySubstate === "PROMOTED").length !== 1) {
    throw Error("Config-only release cannot verify the existing promoted deployment in history");
  }
  const active = candidates.filter(candidate => !terminal.has(candidate.readyState)
    && (!refresh || (candidate.id !== live.id && candidate.readySubstate !== "PROMOTED")));
  // Existing live and historical PROMOTED deployments are not candidates.
  // Any other non-terminal deployment must represent this same manual request.
  const matchingRefresh = refresh && stageIntent?.payload?.refreshFrom === live.id
    && stageIntent.payload?.refreshRequestId === refresh.requestId;
  if (refresh && stageIntent && !stageIntent.closed && !matchingRefresh) {
    throw Error("A prior config-only stage request is unresolved");
  }
  if (active.length > 1) throw Error("More than one non-terminal deployment exists for this SHA");
  let candidate = active[0];
  let stageId = stageIntent?.id;
  if (candidate && (!stageId || candidate.meta?.monitoriaReleaseIntent !== String(stageId)
      || (refresh && !matchingRefresh))) {
    throw Error("Existing deployment is not linked to this coordinator's stage intent");
  }
  if (stageIntent && !stageIntent.closed) {
    const recovered = candidates.filter(item => item.meta?.monitoriaReleaseIntent === String(stageIntent.id));
    if (recovered.length !== 1) throw Error("A prior deployment request for this SHA is unresolved");
    await io.close(stageIntent, "success");
  }
  if (!candidate) {
    if (refresh ? matchingRefresh : stageIntent?.payload?.runId === runId) {
      throw Error(refresh ? "A new explicit config-only request is required to retry this deployment"
        : "A new full qualification is required to retry this deployment");
    }
    await io.verify(sha, runId);
    await io.assertStagingOnly();
    const intent = await io.open(stageTask, sha, { runId,
      ...(refresh ? { refreshFrom: live.id, refreshRequestId: refresh.requestId } : {}),
    });
    stageId = intent.id;
    const id = await requestChange(io, intent, () => io.stage(sha, intent.id, Boolean(refresh) || candidates.length > 0));
    candidate = await io.deployment(id, sha);
    if (candidate.meta?.monitoriaReleaseIntent !== String(intent.id)) {
      throw Error("Vercel did not identify the deployment with the recorded intent");
    }
    // If the result is lost before this write, the next run reconciles by intent ID.
    await io.close(intent, "success");
  }

  await io.waitUntil(async () => {
    candidate = await io.deployment(candidate.id, sha);
    if (candidate.meta?.monitoriaReleaseIntent !== String(stageId)) throw Error("Staged deployment intent changed");
    if (candidate.readyState === "BLOCKED") {
      throw Error("Vercel blocked the staged deployment; waiting for provider resolution before any retry");
    }
    if (terminal.has(candidate.readyState) || (candidate.checksConclusion != null && candidate.checksConclusion !== "succeeded")) {
      throw Error("The staged deployment or its Vercel checks failed");
    }
    return readyToPromote(candidate, io);
  });

  // Check again after the build and as close to promotion as possible.
  await io.verify(sha, runId);
  const current = await io.live();
  if (current.id !== live.id || current.sha !== live.sha) {
    throw Error("Production changed during the build; refusing to replace it");
  }
  const priorRequest = await io.lastAliasRequest();
  if (promotionActive(priorRequest)) throw Error("Vercel reports an active production promotion");
  const intent = await io.open(promotion, sha, {
    deploymentId: candidate.id, fromDeploymentId: live.id, previousRequestAt: priorRequest?.requestedAt ?? 0, runId,
    ...(refresh ? { refreshRequestId: refresh.requestId } : {}),
  });
  try {
    await io.assertStagingOnly();
    const staged = await io.deployment(candidate.id, sha);
    if (staged.meta?.monitoriaReleaseIntent !== String(stageId) || !await readyToPromote(staged, io)) {
      throw Error("Deployment is no longer eligible for promotion");
    }
    const before = await io.live();
    if (before.id !== live.id || before.sha !== live.sha) throw Error("Production changed before promotion");
    if (promotionActive(await io.lastAliasRequest())) throw Error("Vercel reports an active production promotion");
    await io.verify(sha, runId);
  } catch (error) {
    await io.close(intent, "failure");
    throw error;
  }
  await requestChange(io, intent, () => io.promote(candidate.id));
  await io.waitUntil(async () => {
    // Domains may briefly disagree while the accepted promotion is in progress.
    const published = await io.live().catch(() => null);
    if (published?.id === candidate.id && published.sha === sha) return true;
    if (promotionFailed(intent, published, await io.lastAliasRequest())) {
      await io.close(intent, "failure");
      throw Error("Vercel reported a failed production promotion");
    }
    return false;
  });
  await io.close(intent, "success");
  return "published";
}

async function requestChange(io, intent, change) {
  try {
    return await change();
  } catch (error) {
    // These responses explicitly reject the request. Transport errors, conflicts,
    // rate limits and ambiguous provider errors keep the durable intent open.
    if ([400, 401, 403, 404, 422].includes(error.status)) await io.close(intent, "failure");
    throw error;
  }
}

function githubJournal(token, request) {
  if (!token) throw Error("Missing GitHub release token");
  return async (path, { query, body } = {}) => {
    const url = new URL(`https://api.github.com/repos/BigCorps/MonitorIA/deployments${path}`);
    url.search = new URLSearchParams(query).toString();
    const response = await request(url, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json",
        "Content-Type": "application/json", "X-GitHub-Api-Version": "2022-11-28",
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw Error(`GitHub release journal failed (HTTP ${response.status})`);
    return response.json();
  };
}

export function productionReleaseServices(env, request = fetch) {
  const vercel = vercelClient({ token: env.VERCEL_API_TOKEN, teamId: env.VERCEL_TEAM_ID, request });
  const journal = githubJournal(env.GH_TOKEN, request);
  const environment = "monitoria-web-production-journal";
  const project = () => vercel(`/v9/projects/${projectId}`, { query: { rollbackInfo: "true" } });

  async function deployment(id, sha) {
    const result = await readDeployment(vercel, id);
    if (productionSource(result, id).sha !== sha || result.autoAssignCustomDomains !== false) {
      throw Error("Deployment SHA or staged-domain policy does not match");
    }
    return result;
  }

  return {
    verify: (sha, id) => verifyProductionQualification(sha, request, id),
    async assertStagingOnly() {
      const result = await project();
      if (result.id !== projectId || result.autoAssignCustomDomains !== false) {
        throw Error("Vercel must have automatic production domain assignment disabled");
      }
      // Do not stage or promote a new release until its build itself verifies the
      // exact qualified SHA. This also catches a dashboard override/rollback.
      if (result.buildCommand !== "npm run build:vercel" || result.installCommand !== "npm ci") {
        throw Error("Vercel must use the qualified build and pinned install commands");
      }
      // The one approved production check remains configured. Do not treat an
      // empty deployment run list as permission when project policy changed.
      const { checks } = await vercel(`/v2/projects/${projectId}/checks`);
      if (!Array.isArray(checks) || checks.some(check => !check || !Array.isArray(check.targets))) {
        throw Error("Cannot verify Vercel project check policy");
      }
      const active = checks.filter(check => check.deletedAt == null && check.targets.includes("production"));
      const check = active[0];
      if (active.length !== 1 || check.projectId !== projectId
          || !["deployment-alias", "deployment-promotion"].includes(check.blocks)
          || check.source?.kind !== "git-provider" || check.source.provider !== "github"
          || check.source.externalCheckName !== qualificationContext) {
        console.error(`Vercel check policy: activeProduction=${active.length}, projectMatches=${check?.projectId === projectId}, blocking=${["deployment-alias", "deployment-promotion"].includes(check?.blocks)}, github=${check?.source?.kind === "git-provider" && check?.source?.provider === "github"}, contextMatches=${check?.source?.externalCheckName === qualificationContext}`);
        throw Error("Unexpected Vercel production check policy; refusing publication");
      }
    },
    async checkRuns(id) {
      if (!isDeploymentId(id)) throw Error("Invalid check deployment ID");
      const result = await vercel(`/v2/deployments/${id}/check-runs`);
      if (!Array.isArray(result?.runs)) throw Error("Vercel did not return an explicit deployment check list");
      return result.runs;
    },
    async lastAliasRequest() { return (await project()).lastAliasRequest ?? null; },
    live: () => readPublishedProduction(vercel),
    hasDeployableChanges: (base, head) => webScope(changedPaths(base, head)).deploy,
    async lastIntent(task, sha) {
      const [intent] = await journal("", {
        query: { task, environment, per_page: "1", ...(sha ? { sha } : {}) },
      });
      if (!intent) return null;
      if (intent.task !== task || intent.environment !== environment || !isSha(intent.sha)
          || (sha && intent.sha !== sha) || !Number.isSafeInteger(intent.id)) {
        throw Error("GitHub release journal returned an unexpected record");
      }
      const [status] = await journal(`/${intent.id}/statuses`, { query: { per_page: "1" } });
      return { ...intent, closed: ["success", "failure"].includes(status?.state) };
    },
    async open(task, sha, payload) {
      const intent = await journal("", {
        body: {
          ref: sha, task, environment, payload, auto_merge: false,
          required_contexts: ["monitoria/web-production-sha"], production_environment: false,
        },
      });
      if (!Number.isSafeInteger(intent.id) || intent.sha !== sha) throw Error("Release intent was not recorded");
      return intent;
    },
    async close(intent, state) {
      await journal(`/${intent.id}/statuses`, { body: { state, auto_inactive: false } });
    },
    async candidates(sha) {
      const page = await vercel("/v6/deployments", {
        query: { projectId, sha, target: "production", limit: "100" },
      });
      if (page.pagination?.next) throw Error("Vercel deployment history is incomplete");
      return Promise.all(page.deployments.map(item => {
        if (item.state === "DELETED" && isDeploymentId(item.uid)) {
          return { id: item.uid, readyState: "DELETED", meta: item.meta };
        }
        return deployment(item.uid, sha);
      }));
    },
    async stage(sha, intentId, replacesFailedBuild) {
      const created = await vercel("/v13/deployments", {
        query: replacesFailedBuild ? { forceNew: "1" } : undefined,
        body: {
          name: "monitoria", project: projectId, target: "production",
          autoAssignCustomDomains: false,
          gitSource: { type: "github", repoId: 1315024254, ref: "main", sha },
          meta: { monitoriaReleaseIntent: String(intentId) },
        },
      });
      return created.id;
    },
    deployment,
    promote: id => vercel(`/v10/projects/${projectId}/promote/${id}`, { body: {} }),
    async waitUntil(read) {
      const deadline = Date.now() + 8 * 60_000;
      do {
        if (await read()) return;
        await sleep(5_000);
      } while (Date.now() < deadline);
      throw Error("Timed out waiting for Vercel; the deployment or promotion may still be in progress");
    },
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const sha = process.env.RELEASE_SHA;
  const runId = Number(process.env.QUALIFICATION_RUN_ID);
  if (!isSha(sha) || !Number.isSafeInteger(runId) || runId <= 0) throw Error("Invalid release candidate");
  let refresh;
  if (process.env.CONFIG_REFRESH_ENABLED === "1") {
    refresh = {
      expectedLiveId: process.env.CONFIG_REFRESH_EXPECTED_LIVE,
      requestId: Number(process.env.CONFIG_REFRESH_REQUEST_ID),
    };
    if (process.env.CONFIG_REFRESH_EXPECTED_SHA !== sha) throw Error("Config-only request SHA does not match");
  } else if (process.env.CONFIG_REFRESH_ENABLED !== "0" && process.env.CONFIG_REFRESH_ENABLED !== undefined) {
    throw Error("Invalid config-only release mode");
  }
  console.log(`MonitorIA ${sha}: ${await releaseProduction(sha, runId, productionReleaseServices(process.env), refresh)}`);
}
