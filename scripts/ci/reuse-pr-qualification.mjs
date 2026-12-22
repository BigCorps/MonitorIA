import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { isFastVisualPaths } from "./visual-fast-scope.mjs";

const repository = "BigCorps/MonitorIA";
const repositoryId = 1315024254;
const workflowId = 353486082;
const workflowPath = ".github/workflows/validate-web.yml";
const workflowRuns = "actions/workflows/validate-web.yml/runs";
const validSha = /^[a-f0-9]{40}$/;

// Deliberately small initial allowlist. Financial logic, API/auth, migrations,
// configuration, dependencies, workflows and all tests always use full main CI.
// The separately content-qualified visual lane below has its own proof.
const presentation = new Set([
  "app/dashboard/events/[eventId]/event-media.tsx",
  "app/dashboard/events/pdv-sale/sale-media.tsx",
]);
export function isReusablePresentationChange(files) {
  return Array.isArray(files) && files.length > 0 && files.length < 100
    && files.every(f => f?.status === "modified" && typeof f.filename === "string"
      && (presentation.has(f.filename)
        || /^app\/dashboard\/(?:events|recordings|intelligence|sessions)\/(?:[^/]+\/)*[^/]+\.module\.css$/.test(f.filename)));
}

export const fullWebSteps = [
  "Checkout the candidate SHA",
  "Setup Node.js 22",
  "Record toolchain",
  "Install and audit cached package integrity",
  "Setup Python for the ONNX test",
  "Install real-media test dependencies",
  "Verify and prepare web components and all test profiles",
  "TypeScript check",
  "Full suite with all real-media and Docker profiles",
  "Python private audit client",
  "Native PostgreSQL 17.6 Avisos financial and security regressions",
  "Production build with the verified components",
  "Record the qualified source",
];

export const fastVisualSteps = [
  "Checkout the candidate SHA",
  "Determine if web qualification is required",
  "Check visual candidate scope",
  "Setup Node.js 22",
  "Record toolchain",
  "Install and audit cached package integrity",
  "Classify small visual changes",
  "TypeScript check",
  "Run focused visual regressions",
  "Record the qualified source",
];

function provenJob(jobs, run, name, steps) {
  const matches = Array.isArray(jobs) ? jobs.filter(j => j.name === name) : [];
  return matches.length === 1 && matches[0].run_id === run.id
    && matches[0].head_sha === run.head_sha && matches[0].conclusion === "success"
    && steps.every(s => matches[0].steps?.filter(step => step.name === s).length === 1
      && matches[0].steps.some(step => step.name === s && step.conclusion === "success"));
}

// Only consumes GitHub-authenticated metadata. Any ambiguity is a rejection;
// the main workflow falls back to complete qualification. No PR artifacts,
// logs, comments, user labels, status strings or cached result are trusted.
export async function verifyReusablePRTree(sha, github) {
  const fail = () => { throw Error("No reusable exact PR tree qualification"); };
  if (!validSha.test(sha)) fail();
  const commit = await github(`commits/${sha}?per_page=100`);
  const parents = commit.parents;
  const base = parents?.[0]?.sha;
  const tree = commit.commit?.tree?.sha;
  if (commit.sha !== sha || ![1,2].includes(parents?.length)
      || !validSha.test(base) || !validSha.test(tree)) fail();

  // Read official PR association; a single-parent commit is only eligible
  // for the new content-qualified visual lane, never the legacy full reuse.
  const prs = await github(`commits/${sha}/pulls?per_page=100`);
  const matches = Array.isArray(prs) && prs.length < 100 ? prs.filter(pr =>
    pr.merge_commit_sha === sha && pr.merged_at && pr.base?.ref === "main" &&
    pr.base?.repo?.id === repositoryId && pr.head?.repo?.id === repositoryId) : [];
  if (matches.length !== 1 || !Number.isSafeInteger(matches[0].number)) fail();
  const pr = matches[0], head = pr.head?.sha;
  if (!validSha.test(head) || (parents.length === 2 && parents[1]?.sha !== head)) fail();
  const source = await github(`git/commits/${head}`);
  if (source.sha !== head || source.tree?.sha !== tree) fail();

  const diff = await github(`compare/${base}...${sha}?per_page=100`);
  if (diff.base_commit?.sha !== base || diff.merge_base_commit?.sha !== base) fail();
  const visual = isFastVisualPaths(diff.files);
  const legacy = parents.length === 2 && isReusablePresentationChange(diff.files);
  if (!visual && !legacy) fail();

  const mergedAt = Date.parse(pr.merged_at);
  if (!Number.isFinite(mergedAt)) fail();
  const runs = (await github(`${workflowRuns}?event=pull_request&head_sha=${head}&per_page=100`)).workflow_runs;
  // Select the newest official run for this exact head/ref; reject an
  // ambiguous association instead of falling back to an older successful run.
  const related = Array.isArray(runs) && runs.length < 100 ? runs.filter(r => r.event === "pull_request"
    && r.head_sha === head && r.head_branch === pr.head.ref && r.path === workflowPath
    && r.workflow_id === workflowId && r.repository?.id === repositoryId
    && r.head_repository?.id === repositoryId) : [];
  const run = related[0];
  if (!run || !Array.isArray(run.pull_requests) || run.pull_requests.length !== 1
      || !run.pull_requests.some(p => p.number === pr.number && p.head?.sha === head
        && p.base?.ref === "main" && p.base?.sha === base)
      || run.status !== "completed" || run.conclusion !== "success"
      || !Number.isSafeInteger(run.id) || run.id <= 0
      || !Number.isSafeInteger(run.run_attempt) || run.run_attempt <= 0
      || !Number.isFinite(Date.parse(run.updated_at)) || Date.parse(run.updated_at) > mergedAt) fail();
  const jobs = (await github(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`)).jobs;
  const attested = provenJob(jobs, run, `Attest qualified tree ${tree}`,
    ["Checkout the attested integration commit", "Verify qualified integration tree"]);
  if (!attested || !(legacy && provenJob(jobs, run, "MonitorIA Web Review", fullWebSteps)
      || visual && provenJob(jobs, run, "MonitorIA Web Review", fastVisualSteps))) fail();

  return { base, head, tree, pr: pr.number, runId: run.id };
}

export function githubReader(request = fetch, token) {
  return async path => {
    const response = await request(new URL(`/repos/${repository}/${path}`, "https://api.github.com"), {
      headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
        ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw Error(`GitHub qualification lookup failed (HTTP ${response.status})`);
    return response.json();
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { GITHUB_SHA: sha, BEFORE_SHA: before, PUBLISHED_SHA: published } = process.env;
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
  let reused = false;
  try {
    if (!validSha.test(sha) || !validSha.test(before) || published !== before
        || git("rev-parse", "HEAD") !== sha || git("rev-parse", "HEAD^1") !== before) throw Error("Production baseline mismatch");
    const parents=git("rev-list","--parents","-n","1","HEAD").split(" ").length-1;
    if (![1,2].includes(parents) || (parents === 2 &&
        git("rev-parse", "HEAD^2^{tree}") !== git("rev-parse", "HEAD^{tree}"))) throw Error("Production tree mismatch");
    const files = git("diff", "--no-renames", "--name-status", before, sha, "--").split("\n").map(line => {
      const [status, filename, ...extra] = line.split("\t");
      return {status: status === "M" && extra.length === 0 ? "modified" : "other", filename};
    });
    const stats = git("diff","--no-renames","--numstat",before,sha,"--").split("\n").map(line=>{
      const [a,d,filename,...extra]=line.split("\t");
      return {filename,status:extra.length===0 && /^\d+$/.test(a) && /^\d+$/.test(d)?"modified":"other",
        additions:Number(a),deletions:Number(d)};
    });
    const raw=git("diff","--no-renames","--raw","-z",before,sha,"--").split("\0");
    const regular=raw.length === stats.length*2+1 && raw.slice(0,-1).every((line,i)=>
      i%2===0 ? /^:100644 100644 [a-f0-9]+ [a-f0-9]+ M$/.test(line) : stats.some(f=>f.filename===line));
    if (!(parents === 2 && isReusablePresentationChange(files)) &&
        !(regular && isFastVisualPaths(stats))) throw Error("Full qualification scope");
    const result = await verifyReusablePRTree(sha, githubReader(fetch, process.env.GH_TOKEN));
    if (result.base !== before || result.tree !== git("rev-parse", "HEAD^{tree}")) throw Error("Tree identity mismatch");
    console.error(`Identical qualified PR tree: #${result.pr}, run ${result.runId}, tree ${result.tree}`);
    reused = true;
  } catch {
    // Missing metadata, API outages, unsupported merge methods, unqualified
    // PRs or a changed pipeline always return to the existing full suite.
    console.error("PR-tree reuse unavailable; qualifying main in full");
  }
  console.log(`reuse=${reused}`);
}
