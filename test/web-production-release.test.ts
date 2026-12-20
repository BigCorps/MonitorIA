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
  const checkRuns = new Map<string, Awaited<ReturnType<IO["checkRuns"]>>>();
  const writes: string[] = [];
  const io: IO = {
    async verify(sha, id) {
      if (sha !== main || approvals.get(sha) !== id) throw Error("stale or unqualified source");
    },
    async assertStagingOnly() {},
    async checkRuns(id) { return checkRuns.get(id) ?? []; },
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
      checkRuns.set(id, [{ deploymentId: id, projectId, status: "completed", conclusion: "succeeded" }]);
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
    io, writes, deployments, intents, approvals, checkRuns,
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
  assert.doesNotMatch(yaml, /github\.event\.workflow_run\.head_sha|continue-on-error/);
  assert.match(yaml, /workflow_dispatch:\s+inputs:/);
  assert.match(yaml, /github\.ref == 'refs\/heads\/main' && github\.ref_protected/);
  assert.match(yaml, /github\.actor == github\.repository_owner && github\.triggering_actor == github\.repository_owner/);
  assert.match(yaml, /MONITORIA_WEB_CONFIG_REFRESH_ENABLED == 'true' && inputs\.confirmation == 'CONFIG_ONLY'/);
  assert.match(yaml, /"\$CONFIG_EXPECTED_SHA" == "\$current" && "\$GITHUB_SHA" == "\$current"/);
});

test("the provider adapter journals an exact Git source and stages it without assigning production aliases", async () => {
  let autoAssign = true;
  let buildCommand = "npm run build";
  const configured = { projectId, blocks: "deployment-promotion", targets: ["production"],
    source: { kind: "git-provider", provider: "github", externalCheckName: "monitoria/web-production-sha" } };
  let projectChecks: unknown = [configured];
  let deploymentChecks: unknown = [];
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
      return Response.json({ id: projectId, autoAssignCustomDomains: autoAssign, buildCommand, installCommand: "npm ci" });
    }
    if (input.pathname === `/v2/projects/${projectId}/checks`) {
      assert.equal(init?.method, "GET");
      return Response.json({ checks: projectChecks });
    }
    if (input.pathname === "/v2/deployments/dpl_staged/check-runs") {
      assert.equal(init?.method, "GET");
      return Response.json({ runs: deploymentChecks });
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
  await assert.rejects(io.assertStagingOnly(), /qualified build and pinned install commands/);
  buildCommand = "npm run build:vercel";
  await io.assertStagingOnly();
  for (const changed of [[], [configured, configured], [{ ...configured, targets: ["preview"] }],
    [{ ...configured, source: { ...configured.source, externalCheckName: "other" } }],
    [{ ...configured, projectId: "prj_other" }], [{ ...configured, blocks: "none" }]]) {
    projectChecks = changed;
    await assert.rejects(io.assertStagingOnly(), /Unexpected Vercel production check policy/);
  }
  projectChecks = null;
  await assert.rejects(io.assertStagingOnly(), /Cannot verify/);
  projectChecks = [configured];
  const intent = await io.open("monitoria-web-stage", first, { runId: 1 });
  assert.equal(await io.stage(first, intent.id, false), "dpl_staged");
  assert.deepEqual(await io.checkRuns("dpl_staged"), []);
  deploymentChecks = null;
  await assert.rejects(io.checkRuns("dpl_staged"), /explicit deployment check list/);
  assert.deepEqual(events, ["journal", "stage"]);
});

test("automatic Git deployments are restricted to staging, including main and feature branches", () => {
  const cfg = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  assert.deepEqual(cfg.git?.deploymentEnabled, { "**": false, staging: true });
});

test("even a provider-ready staged deployment fails closed if qualification changes after the promotion intent", async () => {
  const { io, approvals, intents, writes } = fixture();
  const open = io.open;
  io.open = async (...args) => {
    const result = await open(...args);
    if (args[0] === "monitoria-web-promote") approvals.delete(first);
    return result;
  };
  await assert.rejects(releaseProduction(first, 1, io), /stale or unqualified source/);
  assert.deepEqual(writes, [`stage:${first}`]);
  assert.equal(intents.at(-1)?.closed, true);
});

test("explicit Vercel zero-run staged mode uses independent qualification and rechecks absence before promotion", async () => {
  const { io, deployments, checkRuns, writes } = fixture();
  const stage = io.stage;
  const check = io.checkRuns;
  let checksRead = 0;
  io.stage = async (...args) => {
    const id = await stage(...args);
    const deployment = deployments.at(-1)!;
    delete deployment.checksState;
    delete deployment.checksConclusion;
    checkRuns.set(id, []);
    return id;
  };
  io.checkRuns = async id => { checksRead++; return check(id); };
  assert.equal(await releaseProduction(first, 1, io), "published");
  assert.equal(checksRead, 2);
  assert.deepEqual(writes, [`stage:${first}`, `promote:${first}`]);
});

test("no-run staged mode cannot promote if qualification is withdrawn after promotion intent", async () => {
  const { io, approvals, deployments, checkRuns, writes, intents } = fixture();
  const stage = io.stage;
  io.stage = async (...args) => {
    const id = await stage(...args);
    delete deployments.at(-1)!.checksState;
    delete deployments.at(-1)!.checksConclusion;
    checkRuns.set(id, []);
    return id;
  };
  const open = io.open;
  io.open = async (...args) => {
    const intent = await open(...args);
    if (args[0] === "monitoria-web-promote") approvals.delete(first);
    return intent;
  };
  await assert.rejects(releaseProduction(first, 1, io), /stale or unqualified/);
  assert.deepEqual(writes, [`stage:${first}`]);
  assert.equal(intents.at(-1)?.closed, true);
});

test("neither a pending, failed, mismatched, nor unavailable provider check permits promotion", async () => {
  for (const scenario of ["pending-run", "failed-run", "neutral-run", "mismatched-run", "unavailable", "pending-aggregate", "non-staged", "failed-aggregate"]) {
    const { io, deployments, checkRuns, writes } = fixture();
    const stage = io.stage;
    io.stage = async (...args) => {
      const id = await stage(...args);
      const d = deployments.at(-1)!;
      delete d.checksState;
      delete d.checksConclusion;
      checkRuns.set(id, []);
      if (scenario === "pending-run") checkRuns.set(id, [{ deploymentId: id, status: "running" }]);
      if (scenario === "failed-run") checkRuns.set(id, [{ deploymentId: id, status: "completed", conclusion: "failed" }]);
      if (scenario === "neutral-run") checkRuns.set(id, [{ deploymentId: id, status: "completed", conclusion: "neutral" }]);
      if (scenario === "mismatched-run") checkRuns.set(id, [{ deploymentId: "dpl_other", status: "completed", conclusion: "succeeded" }]);
      if (scenario === "pending-aggregate") d.checksState = "registered";
      if (scenario === "failed-aggregate") d.checksConclusion = "failed";
      if (scenario === "non-staged") d.readySubstate = "PROMOTED";
      if (scenario === "unavailable") io.checkRuns = async () => { throw Error("provider unavailable"); };
      return id;
    };
    await assert.rejects(releaseProduction(first, 1, io), scenario);
    assert.deepEqual(writes, [`stage:${first}`], scenario);
  }
});

test("a new pending check after a no-run observation closes the promotion intent without sending the request", async () => {
  const { io, deployments, checkRuns, writes, intents } = fixture();
  const stage = io.stage;
  io.stage = async (...args) => {
    const id = await stage(...args);
    delete deployments.at(-1)!.checksState;
    delete deployments.at(-1)!.checksConclusion;
    checkRuns.set(id, []);
    return id;
  };
  const read = io.checkRuns;
  let count = 0;
  io.checkRuns = async id => ++count === 1 ? read(id) : [{ deploymentId: id, status: "queued" }];
  await assert.rejects(releaseProduction(first, 1, io), /no longer eligible/);
  assert.deepEqual(writes, [`stage:${first}`]);
  assert.equal(intents.at(-1)?.closed, true);
});

// A config-only request is never inferred from a normal workflow completion.
function configFixture() {
  const f = fixture();
  const promote = f.io.promote;
  f.io.promote = async id => {
    await promote(id);
    const published = f.deployments.find(d => d.id === id)!;
    published.readySubstate = "PROMOTED";
  };
  return f;
}

test("config-only publication binds the exact already-qualified live deployment and forces a fresh build", async () => {
  const { io, deployments, writes, intents } = configFixture();
  await releaseProduction(first, 1, io);
  const live = await io.live();
  const stage = io.stage;
  let forceNew = false;
  io.stage = async (sha, intentId, force) => {
    forceNew = Boolean(force);
    return stage(sha, intentId, force);
  };
  const request = { expectedLiveId: live.id, requestId: 101 };
  assert.equal(await releaseProduction(first, 1, io), "unchanged");
  assert.equal(await releaseProduction(first, 1, io, request), "published");
  assert.equal(forceNew, true);
  assert.equal(deployments.length, 2);
  assert.deepEqual(intents.find(x => x.task === "monitoria-web-stage-config")?.payload,
    { runId: 1, refreshFrom: live.id, refreshRequestId: 101 });
  assert.equal((await io.live()).sha, first);
  assert.notEqual((await io.live()).id, live.id);
  assert.equal(await releaseProduction(first, 1, io, request), "unchanged");
  assert.equal(await releaseProduction(first, 1, io), "unchanged");
  assert.deepEqual(writes, [`stage:${first}`, `promote:${first}`, `stage:${first}`, `promote:${first}`]);
  // A later request binds the new live deployment, not a stale one.
  assert.equal(await releaseProduction(first, 1, io,
    { expectedLiveId: (await io.live()).id, requestId: 102 }), "published");
  assert.equal(deployments.length, 3);
});

test("config-only refuses wrong SHA, stale live id, malformed request, unqualified or changed main", async () => {
  const f = configFixture();
  await releaseProduction(first, 1, f.io);
  const live = await f.io.live();
  const n = f.writes.length;
  for (const refresh of [{ expectedLiveId: "dpl_other", requestId: 11 },
    { expectedLiveId: live.id, requestId: 0 }, { expectedLiveId: "not-a-deploy", requestId: 11 }]) {
    await assert.rejects(releaseProduction(first, 1, f.io, refresh), /Config-only release|Invalid explicitly authorized/);
  }
  f.changeMain(hotfix);
  await assert.rejects(releaseProduction(hotfix, 2, f.io, { expectedLiveId: live.id, requestId: 11 }), /exact expected/);
  await assert.rejects(releaseProduction(first, 1, f.io, { expectedLiveId: live.id, requestId: 11 }), /stale or unqualified/);
  assert.equal(f.writes.length, n);
});

test("config-only lost create response is reconciled by the same request, never an unrelated request", async () => {
  const f = configFixture();
  await releaseProduction(first, 1, f.io);
  const request = { expectedLiveId: (await f.io.live()).id, requestId: 44 };
  const stage = f.io.stage;
  f.io.stage = async (...args) => { await stage(...args); throw Error("connection lost"); };
  await assert.rejects(releaseProduction(first, 1, f.io, request), /connection lost/);
  f.io.stage = stage;
  await assert.rejects(releaseProduction(first, 1, f.io, { ...request, requestId: 45 }), /prior config-only stage/);
  assert.equal(await releaseProduction(first, 1, f.io, request), "published");
  assert.equal(f.deployments.length, 2);
});

test("config-only ambiguous creation and an unrelated staged build fail closed", async () => {
  const f = configFixture();
  await releaseProduction(first, 1, f.io);
  const request = { expectedLiveId: (await f.io.live()).id, requestId: 51 };
  f.io.stage = async () => { throw Error("unknown result"); };
  await assert.rejects(releaseProduction(first, 1, f.io, request), /unknown result/);
  await assert.rejects(releaseProduction(first, 1, f.io, request), /deployment request .*unresolved/);
  await assert.rejects(releaseProduction(first, 1, f.io, { ...request, requestId: 52 }), /prior config-only stage/);
  assert.equal(f.deployments.length, 1);
  const g = configFixture();
  await releaseProduction(first, 1, g.io);
  g.deployments.push({ id: "dpl_unrelated", sha: first, readyState: "READY", readySubstate: "STAGED" });
  await assert.rejects(releaseProduction(first, 1, g.io, { expectedLiveId: (await g.io.live()).id, requestId: 53 }),
    /not linked/);
  assert.equal(g.writes.length, 2);
});

test("config-only lost promotion response reconciles the same request without a second stage or promote", async () => {
  const f = configFixture();
  await releaseProduction(first, 1, f.io);
  const request = { expectedLiveId: (await f.io.live()).id, requestId: 77 };
  const promote = f.io.promote;
  f.io.promote = async id => { await promote(id); throw Error("lost reply"); };
  await assert.rejects(releaseProduction(first, 1, f.io, request), /lost reply/);
  f.io.promote = promote;
  assert.equal(await releaseProduction(first, 1, f.io, request), "unchanged");
  assert.equal(f.writes.length, 4);
  assert.equal(f.intents.at(-1)?.closed, true);
});

test("config-only still rejects removed qualification, failed checks and changed production before promotion", async () => {
  for (const condition of ["qualification", "check", "domain"]) {
    const f = configFixture();
    await releaseProduction(first, 1, f.io);
    const request = { expectedLiveId: (await f.io.live()).id, requestId: 88 };
    const stage = f.io.stage;
    f.io.stage = async (...args) => {
      const id = await stage(...args);
      if (condition === "qualification") f.approvals.delete(first);
      if (condition === "check") f.deployments.at(-1)!.checksConclusion = "failed";
      if (condition === "domain") f.serve({ id: "dpl_elsewhere", sha: first });
      return id;
    };
    await assert.rejects(releaseProduction(first, 1, f.io, request));
    assert.equal(f.writes.length, 3);
    assert.equal(f.writes.at(-1), `stage:${first}`);
  }
});

test("provider config-only staging forces a fresh staged deployment for the same SHA", async () => {
  const request: typeof fetch = async (input, init) => {
    assert.ok(input instanceof URL);
    assert.equal(input.origin, "https://api.vercel.com");
    assert.equal(input.pathname, "/v13/deployments");
    assert.equal(input.searchParams.get("forceNew"), "1");
    assert.equal(init?.method, "POST");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.autoAssignCustomDomains, false);
    assert.equal(body.gitSource.sha, first);
    assert.equal(body.meta.monitoriaReleaseIntent, "42");
    return Response.json({ id: "dpl_config" });
  };
  const io = productionReleaseServices({
    GH_TOKEN: "github-fixture", VERCEL_API_TOKEN: "vercel-fixture", VERCEL_TEAM_ID: "team_Test42",
  }, request);
  assert.equal(await io.stage(first, 42, true), "dpl_config");
});

test("config-only does not retry a failed build under the same manual request and allows a new explicit one", async () => {
  const f = configFixture();
  await releaseProduction(first, 1, f.io);
  const request = { expectedLiveId: (await f.io.live()).id, requestId: 61 };
  const stage = f.io.stage;
  f.io.stage = async (...args) => {
    const id = await stage(...args);
    f.deployments.at(-1)!.readyState = "ERROR";
    return id;
  };
  await assert.rejects(releaseProduction(first, 1, f.io, request), /staged deployment/);
  f.io.stage = stage;
  await assert.rejects(releaseProduction(first, 1, f.io, request), /new explicit config-only request/);
  assert.equal(await releaseProduction(first, 1, f.io, { ...request, requestId: 62 }), "published");
  assert.equal(f.deployments.length, 3);
});

test("config-only fails closed when provider history cannot prove the existing published deployment", async () => {
  const f = configFixture();
  await releaseProduction(first, 1, f.io);
  const request = { expectedLiveId: (await f.io.live()).id, requestId: 65 };
  f.io.candidates = async () => [];
  await assert.rejects(releaseProduction(first, 1, f.io, request), /verify the existing promoted deployment/);
  assert.equal(f.writes.length, 2);
});
