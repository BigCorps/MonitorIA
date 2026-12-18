import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { productionReleaseServices, releaseProduction } from "../scripts/ci/release-web-production.mjs";
import { projectId, readPublishedProduction } from "../scripts/ci/vercel-production.mjs";

const initial = { id: "dpl_previous", sha: "a".repeat(40) };
const first = "b".repeat(40);
const hotfix = "c".repeat(40);
type IO = Parameters<typeof releaseProduction>[2];
type Intent = Awaited<ReturnType<IO["open"]>> & { task: string };
type AliasRequest = Awaited<ReturnType<IO["lastAliasRequest"]>>;

function fixture() {
  let main = first;
  let publicSource = initial;
  let aliasRequest: AliasRequest = null;
  const approvals = new Map([[first, 1], [hotfix, 2]]);
  const intents: Intent[] = [];
  const deployments: (Awaited<ReturnType<IO["deployment"]>> & { sha: string })[] = [];
  const writes: string[] = [];
  const io: IO = {
    async verify(sha, id) {
      if (sha !== main || approvals.get(sha) !== id) throw Error("stale or unqualified source");
    },
    async assertStagingOnly() {},
    async lastAliasRequest() { return aliasRequest; },
    async live() { return publicSource; },
    hasDeployableChanges(base, sha) { return base !== sha; },
    async lastIntent(task, sha) { return intents.findLast(row => row.task === task && (!sha || row.sha === sha)) ?? null; },
    async open(task, sha, payload) {
      const row = { id: intents.length + 1, sha, payload, task, closed: false };
      intents.push(row);
      return row;
    },
    async close(row) { row.closed = true; },
    async candidates(sha) { return deployments.filter(item => item.sha === sha); },
    async stage(sha, intentId) {
      writes.push(`stage:${sha}`);
      const id = `dpl_candidate${intentId}`;
      deployments.push({
        id, sha, readyState: "READY", readySubstate: "STAGED",
        checksState: "completed", checksConclusion: "succeeded", meta: { monitoriaReleaseIntent: String(intentId) },
      });
      return id;
    },
    async deployment(id, sha) {
      const result = deployments.find(item => item.id === id && item.sha === sha);
      assert.ok(result);
      return result;
    },
    async promote(id) {
      const target = deployments.find(item => item.id === id);
      assert.ok(target);
      writes.push(`promote:${target.sha}`);
      publicSource = { id, sha: target.sha };
    },
    async waitUntil(read) { if (!await read()) throw Error("operation did not settle"); },
  };
  return {
    io, writes, deployments, intents, approvals,
    changeMain: (sha: string) => { main = sha; },
    serve: (value: typeof initial) => { publicSource = value; },
    reportPromotion: (value: AliasRequest) => { aliasRequest = value; },
  };
}

test("an already published revision and a documentation-only deployable tree are idempotent", async () => {
  const { io, writes } = fixture();
  assert.equal(await releaseProduction(first, 1, io), "published");
  assert.equal(await releaseProduction(first, 1, io), "unchanged");
  const before = writes.slice();
  io.hasDeployableChanges = () => false;
  const doc = "d".repeat(40);
  io.verify = async () => {};
  assert.equal(await releaseProduction(doc, 3, io), "unchanged");
  assert.deepEqual(writes, before);
});

test("ambiguous creation does not send a second POST and a hotfix can leave the staged attempt behind", async () => {
  const { io, writes, changeMain } = fixture();
  const stage = io.stage;
  io.stage = async sha => { writes.push(`stage:${sha}`); throw Error("timed out"); };
  await assert.rejects(releaseProduction(first, 1, io), /timed out/);
  await assert.rejects(releaseProduction(first, 1, io), /deployment request .*unresolved/);
  assert.deepEqual(writes, [`stage:${first}`]);
  changeMain(hotfix);
  io.stage = stage;
  assert.equal(await releaseProduction(hotfix, 2, io), "published");
  await assert.rejects(releaseProduction(first, 1, io), /stale/);
  assert.deepEqual(writes, [`stage:${first}`, `stage:${hotfix}`, `promote:${hotfix}`]);
});

test("lost creation response is reconciled to its exact staged deployment", async () => {
  const { io, writes } = fixture();
  const stage = io.stage;
  io.stage = async (...args) => { await stage(...args); throw Error("connection lost"); };
  await assert.rejects(releaseProduction(first, 1, io), /connection lost/);
  assert.equal(await releaseProduction(first, 1, io), "published");
  assert.deepEqual(writes, [`stage:${first}`, `promote:${first}`]);
});

test("an existing build for the exact SHA cannot be promoted without its recorded stage intent", async () => {
  const { io, deployments, writes } = fixture();
  deployments.push({ id: "dpl_external", sha: first, readyState: "READY", readySubstate: "STAGED",
    checksState: "completed", checksConclusion: "succeeded" });
  await assert.rejects(releaseProduction(first, 1, io), /not linked to this coordinator/);
  assert.deepEqual(writes, []);
});

test("failed builds and failed checks never promote, and a full requalification can retry a failed build", async () => {
  const { io, writes, deployments, approvals } = fixture();
  const stage = io.stage;
  io.stage = async (...args) => {
    const id = await stage(...args);
    deployments.at(-1)!.readyState = "ERROR";
    return id;
  };
  await assert.rejects(releaseProduction(first, 1, io), /staged deployment or its Vercel checks failed/);
  await assert.rejects(releaseProduction(first, 1, io), /new full qualification/);
  approvals.set(first, 3);
  io.stage = stage;
  assert.equal(await releaseProduction(first, 3, io), "published");
  assert.deepEqual(writes, [`stage:${first}`, `stage:${first}`, `promote:${first}`]);

  const failedCheck = fixture();
  const directStage = failedCheck.io.stage;
  failedCheck.io.stage = async (...args) => {
    const id = await directStage(...args);
    failedCheck.deployments.at(-1)!.checksConclusion = "failed";
    return id;
  };
  await assert.rejects(releaseProduction(first, 1, failedCheck.io), /Vercel checks failed/);
  assert.deepEqual(failedCheck.writes, [`stage:${first}`]);
  failedCheck.deployments[0].readyState = "BLOCKED";
  failedCheck.approvals.set(first, 3);
  await assert.rejects(releaseProduction(first, 3, failedCheck.io), /Vercel blocked the staged deployment/);
  assert.deepEqual(failedCheck.writes, [`stage:${first}`]);
});

test("missing or pending Vercel checks keep a GitHub-qualified deployment staged", async () => {
  const { io, deployments, intents, writes } = fixture();
  const stage = io.stage;
  io.stage = async (...args) => {
    const id = await stage(...args);
    delete deployments[0].checksState;
    delete deployments[0].checksConclusion;
    return id;
  };
  const notReady = async () => {
    await assert.rejects(releaseProduction(first, 1, io), /operation did not settle/);
    assert.deepEqual(writes, [`stage:${first}`]);
    assert.equal(intents.length, 1);
    assert.deepEqual(await io.live(), initial);
  };
  await notReady();
  deployments[0].checksState = "running";
  await notReady();
  deployments[0].checksState = "completed";
  await notReady();
  deployments[0].checksConclusion = "succeeded";
  assert.equal(await releaseProduction(first, 1, io), "published");
  assert.deepEqual(writes, [`stage:${first}`, `promote:${first}`]);
});

test("a provider-reported active promotion blocks a new candidate even without a local intent", async () => {
  const { io, reportPromotion, intents, writes } = fixture();
  reportPromotion({ type: "promote", jobStatus: "in-progress", toDeploymentId: "dpl_other",
    fromDeploymentId: initial.id, requestedAt: 10 });
  await assert.rejects(releaseProduction(first, 1, io), /Vercel reports an active production promotion/);
  assert.deepEqual(intents, []);
  assert.deepEqual(writes, []);
  assert.deepEqual(await io.live(), initial);
});

test("an in-flight promotion blocks later writes until aliases prove it completed", async () => {
  const { io, deployments, writes, changeMain, serve } = fixture();
  const promote = io.promote;
  io.promote = async () => { writes.push(`promote:${first}`); throw Error("unknown POST result"); };
  await assert.rejects(releaseProduction(first, 1, io), /unknown POST result/);
  changeMain(hotfix);
  await assert.rejects(releaseProduction(hotfix, 2, io), /prior production promotion is unresolved/);
  assert.deepEqual(writes, [`stage:${first}`, `promote:${first}`]);
  serve({ id: deployments[0].id, sha: first });
  io.promote = promote;
  assert.equal(await releaseProduction(hotfix, 2, io), "published");
  assert.deepEqual(writes, [`stage:${first}`, `promote:${first}`, `stage:${hotfix}`, `promote:${hotfix}`]);
});

test("a confirmed promotion failure permits retry with the existing staged build", async () => {
  const { io, deployments, writes, approvals, reportPromotion } = fixture();
  const promote = io.promote;
  io.promote = async id => {
    writes.push(`promote:${first}`);
    reportPromotion({ type: "promote", jobStatus: "skipped", toDeploymentId: id, fromDeploymentId: initial.id, requestedAt: 10 });
  };
  await assert.rejects(releaseProduction(first, 1, io), /reported a failed production promotion/);
  approvals.set(first, 3);
  io.promote = promote;
  assert.equal(await releaseProduction(first, 3, io), "published");
  assert.equal(deployments.length, 1);
  assert.deepEqual(writes, [`stage:${first}`, `promote:${first}`, `promote:${first}`]);
});

test("a newer main or changed production during an older build prevents an old promotion", async () => {
  for (const change of ["main", "domain"]) {
    const { io, writes, changeMain, serve } = fixture();
    const inspect = io.deployment;
    io.deployment = async (...args) => {
      const result = await inspect(...args);
      if (change === "main") changeMain(hotfix);
      else serve({ id: "dpl_newer", sha: hotfix });
      return result;
    };
    await assert.rejects(releaseProduction(first, 1, io), /stale|Production changed/);
    assert.deepEqual(writes, [`stage:${first}`]);
  }
});

test("published source resolves all three production aliases instead of the newest READY build", async () => {
  const reads: string[] = [];
  const provider = async (path: string) => {
    reads.push(path);
    if (path.startsWith("/v4/aliases/")) {
      return { alias: path.split("/").at(-1), deploymentId: initial.id, projectId };
    }
    assert.equal(path, `/v13/deployments/${initial.id}`);
    return {
      id: initial.id, target: "production", projectId, readyState: "READY", readySubstate: "PROMOTED",
      gitSource: { type: "github", repoId: 1315024254, ref: "main", sha: initial.sha },
    };
  };
  assert.deepEqual(await readPublishedProduction(provider), initial);
  assert.equal(reads.filter(path => path.startsWith("/v4/aliases/")).length, 3);
  await assert.rejects(readPublishedProduction(async path => path.endsWith("/vip.monitoria.cam")
    ? { alias: "vip.monitoria.cam", deploymentId: "dpl_other", projectId } : provider(path)), /domains disagree/);
  await assert.rejects(readPublishedProduction(async path => path.startsWith("/v13/")
    ? { ...await provider(path), readySubstate: "STAGED" } : provider(path)), /fully promoted/);
  await assert.rejects(readPublishedProduction(async path => path.startsWith("/v13/")
    ? { ...await provider(path), gitSource: { type: "github", repoId: 42, org: "BigCorps", repo: "MonitorIA", ref: "main", sha: initial.sha } }
    : provider(path)), /verified Git production source/);
});

test("production has one non-cancelable coordinator, disabled by default and independent of an event's SHA", () => {
  const yaml = readFileSync(new URL("../.github/workflows/release-web-production.yml", import.meta.url), "utf8");
  assert.match(yaml, /group: monitoria-vercel-production\s+cancel-in-progress: false/);
  assert.match(yaml, /MONITORIA_WEB_RELEASE_ENABLED == 'true'/);
  assert.match(yaml, /github\.event\.workflow_run\.workflow_id == 353486082/);
  assert.match(yaml, /-f branch=main -f head_sha="\$current"/);
  assert.doesNotMatch(yaml, /workflow_dispatch:|github\.event\.workflow_run\.head_sha|continue-on-error/);
});

test("the provider adapter journals an exact Git source and stages it without assigning production aliases", async () => {
  let autoAssign = true;
  const events: string[] = [];
  const request: typeof fetch = async (input, init) => {
    assert.ok(input instanceof URL);
    assert.equal(init?.redirect, "error");
    if (input.origin === "https://api.github.com") {
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer github-fixture");
      assert.equal(input.pathname, "/repos/BigCorps/MonitorIA/deployments");
      assert.equal(init?.method, "POST");
      assert.deepEqual(JSON.parse(String(init?.body)), {
        ref: first, task: "monitoria-web-stage", environment: "monitoria-web-production-journal",
        payload: { runId: 1 }, auto_merge: false, required_contexts: ["monitoria/web-production-sha"],
        production_environment: false,
      });
      events.push("journal");
      return Response.json({ id: 42, sha: first });
    }
    assert.equal(input.origin, "https://api.vercel.com");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer vercel-fixture");
    assert.equal(input.searchParams.get("teamId"), "team_Test42");
    if (input.pathname === `/v9/projects/${projectId}`) {
      assert.equal(input.searchParams.get("rollbackInfo"), "true");
      return Response.json({ id: projectId, autoAssignCustomDomains: autoAssign });
    }
    assert.equal(input.pathname, "/v13/deployments");
    assert.equal(input.searchParams.has("forceNew"), false);
    assert.equal(init?.method, "POST");
    assert.deepEqual(JSON.parse(String(init?.body)), {
      name: "monitoria", project: projectId, target: "production", autoAssignCustomDomains: false,
      gitSource: { type: "github", repoId: 1315024254, ref: "main", sha: first },
      meta: { monitoriaReleaseIntent: "42" },
    });
    events.push("stage");
    return Response.json({ id: "dpl_staged" });
  };
  const io = productionReleaseServices({
    GH_TOKEN: "github-fixture", VERCEL_API_TOKEN: "vercel-fixture", VERCEL_TEAM_ID: "team_Test42",
  }, request);
  await assert.rejects(io.assertStagingOnly(), /automatic production domain assignment disabled/);
  autoAssign = false;
  await io.assertStagingOnly();
  const intent = await io.open("monitoria-web-stage", first, { runId: 1 });
  assert.equal(await io.stage(first, intent.id, false), "dpl_staged");
  assert.deepEqual(events, ["journal", "stage"]);
});

test("the provider adapter rejects a successful, staged check for a different Git SHA", async () => {
  const id = "dpl_staged";
  const result = {
    id, projectId, target: "production", autoAssignCustomDomains: false,
    readyState: "READY", readySubstate: "STAGED", checksState: "completed", checksConclusion: "succeeded",
    gitSource: { type: "github", repoId: 1315024254, ref: "main", sha: hotfix },
  };
  const request: typeof fetch = async (input, init) => {
    assert.ok(input instanceof URL);
    assert.equal(input.origin, "https://api.vercel.com");
    assert.equal(input.pathname, `/v13/deployments/${id}`);
    assert.equal(input.searchParams.get("withGitRepoInfo"), "true");
    assert.equal(init?.method, "GET");
    return Response.json(result);
  };
  const io = productionReleaseServices({
    GH_TOKEN: "github-fixture", VERCEL_API_TOKEN: "vercel-fixture", VERCEL_TEAM_ID: "team_Test42",
  }, request);
  await assert.rejects(io.deployment(id, first), /Deployment SHA or staged-domain policy does not match/);
  assert.deepEqual(await io.deployment(id, hotfix), result);
});
