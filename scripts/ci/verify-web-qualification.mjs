import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const repository = "BigCorps/MonitorIA";
const repositoryId = 1315024254;
const workflow = "validate-web.yml";
const workflowId = 353486082;
const productionEvents = new Set(["push", "workflow_dispatch"]);
const qualifiedSteps = [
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
const validSha = /^[a-f0-9]{40}$/;

export async function verifyProductionQualification(sha, request = fetch, expectedRunId) {
  if (!validSha.test(sha)) throw Error("Missing or invalid production SHA");

  // MonitorIA is public. Read Actions metadata without a deploy credential.
  async function github(path) {
    const response = await request(new URL(`/repos/${repository}/${path}`, "https://api.github.com"), {
      headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw Error(`GitHub qualification lookup failed (HTTP ${response.status})`);
    return response.json();
  }

  const query = new URLSearchParams({ branch: "main", head_sha: sha });
  const [main, { workflow_runs: runs }] = await Promise.all([
    github("branches/main"),
    github(`actions/workflows/${workflow}/runs?${query}`),
  ]);
  if (main.protected !== true || main.commit?.sha !== sha) {
    throw Error("Production requires the current protected main SHA");
  }

  const run = runs.find(candidate => candidate.head_sha === sha && productionEvents.has(candidate.event)
    && candidate.head_branch === "main" && candidate.path === `.github/workflows/${workflow}`
    && candidate.workflow_id === workflowId
    && candidate.repository?.id === repositoryId && candidate.head_repository?.id === repositoryId);
  if (run?.status !== "completed" || run.conclusion !== "success"
      || (expectedRunId !== undefined && run.id !== expectedRunId)
      || !Number.isSafeInteger(run.id) || !Number.isSafeInteger(run.run_attempt)) {
    throw Error("No completed web qualification for this production SHA");
  }
  const { jobs } = await github(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`);
  const qualification = jobs.find(job => job.name === "MonitorIA Web Review"
    && job.run_id === run.id && job.head_sha === sha && job.conclusion === "success");
  if (!qualifiedSteps.every(name => qualification?.steps?.some(step => step.name === name && step.conclusion === "success"))) {
    throw Error("A successful run without all qualification steps cannot release production");
  }
  if (run.event === "workflow_dispatch" && !qualification.steps.some(step =>
    step.name === "Check the requalification target" && step.conclusion === "success")) {
    throw Error("The manual qualification did not verify the protected main target");
  }
  if (!jobs.some(job => job.name === "Publish production qualification status" && job.run_id === run.id
      && job.head_sha === sha && job.conclusion === "success"
      && job.steps?.some(step => step.name === "Report success for the exact SHA" && step.conclusion === "success"))) {
    throw Error("The exact SHA was not reported by the production qualification workflow");
  }
  // The reporter's historical success is not sufficient: a later status can
  // withdraw qualification. Check the latest occurrence of the exact context.
  const currentStatus = await github(`commits/${sha}/status?per_page=100`);
  const statuses = currentStatus?.statuses;
  const approval = Array.isArray(statuses)
    ? statuses.filter(status => status?.context === "monitoria/web-production-sha") : [];
  // The request URL is already bound to the verified SHA. Some representations
  // omit redundant SHA and creator metadata. The verified official workflow,
  // attempt and reporter job are the primary provenance; reject contradictions.
  const returnedSha = currentStatus?.sha;
  const actor = approval[0]?.creator?.login;
  const shaMatches = returnedSha == null || returnedSha === sha;
  const actorMatches = actor == null || actor === "github-actions[bot]";
  const runMatches = approval[0]?.target_url === `https://github.com/${repository}/actions/runs/${run.id}`;
  if (!shaMatches || approval.length !== 1 || approval[0].state !== "success" || !runMatches || !actorMatches) {
    console.error(`Qualification metadata: sha=${returnedSha == null ? "absent" : shaMatches ? "match" : "mismatch"}, contexts=${approval.length}, success=${approval[0]?.state === "success"}, run=${runMatches}, creator=${actor == null ? "absent" : actorMatches ? "match" : "mismatch"}`);
    throw Error("The current exact-SHA GitHub qualification status is absent, invalid or withdrawn");
  }
  return run.id;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const sha = process.env.VERCEL_GIT_COMMIT_SHA ?? "";
  const branch = process.env.VERCEL_GIT_COMMIT_REF;
  const environment = process.env.VERCEL_ENV;
  const checkout = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();

  if (process.env.VERCEL !== "1" || !validSha.test(sha) || sha !== checkout) {
    throw Error("The Git deployment metadata must match the checked out source");
  }
  execFileSync("git", ["diff", "--quiet", "HEAD", "--", "."], { stdio: "ignore" });
  if (execFileSync("git", ["ls-files", "--others", "--exclude-standard", "-z"]).length) {
    throw Error("The Git deployment checkout contains untracked sources");
  }

  if (environment === "production" && branch === "main") {
    const run = await verifyProductionQualification(sha);
    console.log(`MonitorIA production SHA ${sha}, qualified by GitHub Actions run ${run}`);
  } else if (environment !== "preview" || branch !== "staging") {
    throw Error("Web builds use main for production or staging for visual review");
  }
}
