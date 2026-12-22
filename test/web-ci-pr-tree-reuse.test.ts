import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fastVisualSteps, fullWebSteps, isReusablePresentationChange, verifyReusablePRTree } from "../scripts/ci/reuse-pr-qualification.mjs";
import { verifyProductionQualification } from "../scripts/ci/verify-web-qualification.mjs";

const sha = "a".repeat(40), base = "b".repeat(40), head = "c".repeat(40), tree = "d".repeat(40);
const repo = { id: 1315024254 };
const file = { status: "modified", filename: "app/dashboard/events/[eventId]/event-detail.module.css" };
const makeSteps = (names: string[]) => names.map(name => ({ name, conclusion: "success" }));
function fixture() {
  const pr = { number: 11, merged_at: "2026-12-19T21:20:00Z", merge_commit_sha: sha,
    base: { ref: "main", repo }, head: { sha: head, ref: "fix/ui", repo } };
  const run = { id: 12, run_attempt: 2, head_sha: head, head_branch: "fix/ui", event: "pull_request",
    status: "completed", conclusion: "success", updated_at: "2026-12-19T21:19:00Z",
    path: ".github/workflows/validate-web.yml", workflow_id: 353486082, repository: repo, head_repository: repo,
    pull_requests: [{ number: 11, head: {sha: head}, base: {ref:"main",sha:base} }] };
  const job = (name: string, steps: string[]) => ({ name, run_id: run.id, head_sha: head,
    conclusion: "success", steps: makeSteps(steps) });
  return {
    commit: { sha, parents: [{ sha: base }, { sha: head }], commit: { tree: {sha:tree} } },
    source: { sha:head,tree:{sha:tree} },
    diff: { base_commit: {sha:base}, merge_base_commit:{sha:base}, files: [{...file}] },
    prs: [pr], runs: [run],
    jobs: [job("MonitorIA Web Review", fullWebSteps), job(`Attest qualified tree ${tree}`,
      ["Checkout the attested integration commit", "Verify qualified integration tree"])],
  };
}
function github(f = fixture()) {
  return async (path: string) => {
    if (path === `commits/${sha}?per_page=100`) return f.commit;
    if (path === `git/commits/${head}`) return f.source;
    if (path === `compare/${base}...${sha}?per_page=100`) return f.diff;
    if (path === `commits/${sha}/pulls?per_page=100`) return f.prs;
    if (path === `actions/workflows/validate-web.yml/runs?event=pull_request&head_sha=${head}&per_page=100`) return {workflow_runs:f.runs};
    if (path === "actions/runs/12/attempts/2/jobs?per_page=100") return {jobs:f.jobs};
    throw Error("Unexpected GitHub lookup");
  };
}
test("identical, fully qualified merged PR tree has reusable proof", async () => {
  assert.deepEqual(await verifyReusablePRTree(sha, github()), { base, head, tree, pr:11, runId:12 });
});
test("only explicitly allowlisted presentation modifications enter the fast path", () => {
  assert.ok(isReusablePresentationChange([file]));
  assert.ok(isReusablePresentationChange([{status:"modified",filename:"app/dashboard/events/[eventId]/event-media.tsx"}]));
  for (const path of ["app/api/agent/v2/route.ts", "src/pdv-legal/media-geometry.ts", ".github/workflows/validate-web.yml",
    "scripts/ci/reuse-pr-qualification.mjs", "supabase/migrations/example.sql", "package-lock.json",
    "test/web-ci-policy.test.ts", "app/dashboard/profile/security-settings.module.css", "app/dashboard/events/[eventId]/page.tsx",
    "AGENTS.md"]) assert.equal(isReusablePresentationChange([file,{status:"modified",filename:path}]), false, path);
  for (const status of ["added","removed","renamed","copied"]) assert.equal(isReusablePresentationChange([{...file,status}]),false);
  assert.equal(isReusablePresentationChange(Array(100).fill(file)),false);
  assert.equal(isReusablePresentationChange([]),false);
});
test("PR substitution, stale base, mismatched tree, skipped steps, forks and reruns fail closed", async () => {
  const cases: [(f: ReturnType<typeof fixture>) => void, string][] = [
    [f=>{f.commit.parents.pop()}, "squash/rebase"],
    [f=>{f.commit.sha=head}, "wrong commit"],
    [f=>{f.source.tree.sha=head}, "PR head tree altered by merge resolution"],
    [f=>{f.source.sha=base}, "wrong source commit"],
    [f=>{f.diff.merge_base_commit.sha=head}, "unproven base"],
    [f=>{f.diff.files.push({status:"modified",filename:"package.json"})}, "dependency"],
    [f=>{f.prs[0].merge_commit_sha=head}, "wrong PR merge"],
    [f=>{f.prs[0].head.repo={id:1}}, "fork"],
    [f=>{f.prs.push({...f.prs[0]})}, "ambiguous PR"],
    [f=>{f.runs[0].head_sha=base}, "wrong head"],
    [f=>{f.runs[0].pull_requests[0].base.sha=head}, "stale PR base"],
    [f=>{f.runs[0].pull_requests=[]}, "unbound PR"],
    [f=>{f.runs[0].pull_requests.push({...f.runs[0].pull_requests[0],number:99})}, "ambiguous run PR association"],
    [f=>{f.runs[0].workflow_id=42}, "other workflow"],
    [f=>{f.runs[0].head_repository={id:42}}, "other repo"],
    [f=>{f.runs[0].updated_at="2026-12-19T21:21:00Z"}, "post-merge rerun"],
    [f=>{f.runs[0].conclusion="failure"}, "failed run"],
    [f=>{f.runs.unshift({...f.runs[0],status:"in_progress",conclusion:""})}, "new pending run"],
    [f=>{f.jobs[0].steps[8].conclusion="skipped"}, "skipped full suite"],
    [f=>{f.jobs[0].steps.pop()}, "no final record"],
    [f=>{f.jobs[0].head_sha=base}, "wrong job SHA"],
    [f=>{f.jobs[1].name=`Attest qualified tree ${head}`}, "wrong tree"],
    [f=>{f.jobs[1].steps[1].conclusion="skipped"}, "unverified tree"],
    [f=>{f.jobs.push({...f.jobs[1]})}, "homonymous attestation"],
  ];
  for (const [mutate,label] of cases) {
    const f=fixture();mutate(f);
    await assert.rejects(verifyReusablePRTree(sha,github(f)),/No reusable/,label);
  }
});
test("squash reuses only a narrowly scoped, content-qualified fast visual PR", async () => {
  const f=fixture();
  f.commit.parents.pop();
  Object.assign(f.diff.files[0], {filename:"src/components/landing/hero.tsx",additions:1,deletions:1});
  f.jobs[0].steps=makeSteps(fastVisualSteps);
  assert.deepEqual(await verifyReusablePRTree(sha,github(f)),{base,head,tree,pr:11,runId:12});
  for (const name of fastVisualSteps) {
    const prior=f.jobs[0].steps;
    f.jobs[0].steps=prior.map(s=>s.name===name?{...s,conclusion:"skipped"}:s);
    await assert.rejects(verifyReusablePRTree(sha,github(f)),/No reusable/,name);
    f.jobs[0].steps=prior;
  }
  f.jobs[0].steps=makeSteps(fullWebSteps);
  await assert.rejects(verifyReusablePRTree(sha,github(f)),/No reusable/);
  f.jobs[0].steps=makeSteps(fastVisualSteps);
  f.diff.files.push({status:"modified",filename:"scripts/ci/visual-fast-track.mjs"});
  await assert.rejects(verifyReusablePRTree(sha,github(f)),/No reusable/);
  f.diff.files.pop();
  f.source.tree.sha=base;
  await assert.rejects(verifyReusablePRTree(sha,github(f)),/No reusable/);
  f.source.tree.sha=tree;
  f.runs.unshift({...f.runs[0],pull_requests:[],status:"in_progress"});
  await assert.rejects(verifyReusablePRTree(sha,github(f)),/No reusable/);
});
test("protected main proof and exact current reporter remain mandatory for reused qualification", async () => {
  const f = fixture();
  const mainRun={id:23,run_attempt:1,head_sha:sha,head_branch:"main",event:"push",status:"completed",conclusion:"success",
    path:".github/workflows/validate-web.yml",workflow_id:353486082,repository:repo,head_repository:repo};
  const fastSteps=["Checkout the candidate SHA","Read the published production SHA","Determine if web qualification is required",
    "Look for an identical qualified PR tree","Confirm reused web qualification","Record the qualified source"];
  const mainJobs=[{name:"MonitorIA Web Review",run_id:23,head_sha:sha,conclusion:"success",steps:makeSteps(fastSteps)},
    {name:"Publish production qualification status",run_id:23,head_sha:sha,conclusion:"success",steps:makeSteps(["Report success for the exact SHA"])}];
  let approved=true;
  const request:typeof fetch=async input=>{
    assert.ok(input instanceof URL);
    assert.equal(input.origin,"https://api.github.com");
    const path=input.pathname.replace("/repos/BigCorps/MonitorIA/","")+input.search;
    if(path==="branches/main")return Response.json({protected:true,commit:{sha}});
    if(path.startsWith("actions/workflows/validate-web.yml/runs?branch=main"))return Response.json({workflow_runs:[mainRun]});
    if(path==="actions/runs/23/attempts/1/jobs")return Response.json({jobs:mainJobs});
    if(path===`commits/${sha}/status?per_page=100`)return Response.json({sha,statuses:[{
      context:"monitoria/web-production-sha",state:approved?"success":"failure",
      target_url:"https://github.com/BigCorps/MonitorIA/actions/runs/23",creator:{login:"github-actions[bot]"}}]});
    return Response.json(await github(f)(path));
  };
  assert.equal(await verifyProductionQualification(sha,request,23),23);
  // Same independent Vercel/coordinator verification for an exact squash visual tree.
  const legacyFile={...f.diff.files[0]}, legacySteps=f.jobs[0].steps;
  f.commit.parents.pop();
  Object.assign(f.diff.files[0],{filename:"src/components/landing/hero.tsx",additions:1,deletions:1});
  f.jobs[0].steps=makeSteps(fastVisualSteps);
  assert.equal(await verifyProductionQualification(sha,request,23),23);
  f.jobs[0].steps=makeSteps(fastVisualSteps.filter(step=>step!=="Run focused visual regressions"));
  await assert.rejects(verifyProductionQualification(sha,request,23),/No reusable/);
  f.commit.parents.push({sha:head}); f.diff.files=[legacyFile]; f.jobs[0].steps=legacySteps;
  approved=false;
  await assert.rejects(verifyProductionQualification(sha,request,23),/withdrawn/);
  approved=true;
  f.jobs[1].name="Attest qualified tree "+head;
  await assert.rejects(verifyProductionQualification(sha,request,23),/No reusable/);
  f.jobs[1].name="Attest qualified tree "+tree;
  mainJobs[0].steps[4].conclusion="skipped";
  await assert.rejects(verifyProductionQualification(sha,request,23),/without all qualification steps/);
});
test("attestation runs in a separate read-only job, rechecks the exact checkout; manual main never reuses",()=>{
  const w=readFileSync(new URL("../.github/workflows/validate-web.yml",import.meta.url),"utf8");
  const attest=w.split("\n  attest-pr-tree:\n")[1].split("\n  publish-sha:\n")[0];
  const checkoutPins=[...w.matchAll(/uses: actions\/checkout@([a-f0-9]{40})/g)].map(match=>match[1]);
  assert.equal(checkoutPins.length,2);
  assert.equal(checkoutPins[0],checkoutPins[1],"Attestation must use the identical pinned checkout");
  assert.match(attest,/github\.event_name == 'pull_request'/);
  assert.match(attest,/needs\.validate-web\.outputs\.qualified_sha == github\.sha/);
  assert.match(attest,/test "\$\(git rev-parse HEAD\^\{tree\}\)" = "\$QUALIFIED_TREE"/);
  assert.doesNotMatch(attest,/statuses: write|secrets\.|npm |node |continue-on-error/);
  assert.match(w.split("id: reuse")[1].split("name: Confirm reused")[0],/github\.event_name == 'push'/);
});
