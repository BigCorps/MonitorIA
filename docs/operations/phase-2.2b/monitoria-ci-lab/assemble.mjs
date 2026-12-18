import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [ref, destination, repository, repositoryId, projectId, alias] = process.argv.slice(2);
const projectName = "monitoria-ci-lab";
const productionRepository = "BigCorps/MonitorIA";
const productionRepositoryId = "1315024254";
const productionProjectId = "prj_5YEoHm2nwgMhcQZooDGSYm4okdvk";
if (process.argv.length !== 8 || !/^[A-Za-z0-9][A-Za-z0-9-]*\/monitoria-ci-lab$/.test(repository)
    || !/^[1-9][0-9]*$/.test(repositoryId) || !Number.isSafeInteger(Number(repositoryId))
    || repositoryId === productionRepositoryId || !/^prj_[A-Za-z0-9]+$/.test(projectId)
    || projectId === productionProjectId || !/^monitoria-ci-lab(?:-[a-z0-9]+)*\.vercel\.app$/.test(alias)) {
  throw Error("Usage: node assemble.mjs <ref> <new-directory> <owner/monitoria-ci-lab> <repository-id> <project-id> <lab.vercel.app>");
}

const git = (...args) => execFileSync("git", args, {
  cwd: fileURLToPath(new URL("../../../..", import.meta.url)),
  encoding: "utf8",
});
const sourceSha = git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").trim();
const readSource = path => git("show", sourceSha + ":" + path);
const fixture = path => readFileSync(new URL(path, import.meta.url), "utf8");

// Fail on source drift rather than guessing where to change the copied code.
function replaceOnce(source, expected, replacement) {
  if (source.split(expected).length !== 2) throw Error("Unexpected source shape: " + expected);
  return source.replace(expected, () => replacement);
}

const requiredSteps = '  "Checkout the candidate SHA",\n  "Setup Node.js 22",\n  "Validate the static fixture",\n  "Record the qualified source",\n';
let verifier = readSource("scripts/ci/verify-web-qualification.mjs");
verifier = verifier.replaceAll(productionRepository, repository).replaceAll(productionRepositoryId, repositoryId);
verifier = replaceOnce(verifier, "const workflowId = 353486082;\n", "");
const steps = verifier.match(/(?<=const qualifiedSteps = \[\n)[\s\S]+?(?=\];)/)?.[0];
if (!steps) throw Error("Production qualification steps not found");
verifier = replaceOnce(verifier, steps, requiredSteps);
verifier = replaceOnce(verifier, "const [main, { workflow_runs: runs }]", "const [main, workflowInfo, { workflow_runs: runs }]");
verifier = replaceOnce(verifier, '    github("branches/main"),', '    github("branches/main"),\n    github(`actions/workflows/${workflow}`),');
verifier = replaceOnce(verifier, "  if (main.protected", [
  "  const workflowId = workflowInfo.id;",
  "  if (!Number.isSafeInteger(workflowId) || workflowId <= 0",
  '      || workflowInfo.path !== `.github/workflows/${workflow}` || workflowInfo.state !== "active") {',
  '    throw Error("The lab qualification workflow does not match the registered workflow");',
  "  }",
  "  if (main.protected",
].join("\n"));
verifier = replaceOnce(verifier, "// MonitorIA is public. Read Actions metadata without a deploy credential.",
  "// Read public lab Actions metadata without passing a deploy credential.");

let vercel = readSource("scripts/ci/vercel-production.mjs");
vercel = replaceOnce(vercel, productionProjectId, projectId).replaceAll(productionRepositoryId, repositoryId);
vercel = replaceOnce(vercel, '["monitoria.cam", "vip.monitoria.cam", "monitoria.bigcorps.com.br"]', JSON.stringify([alias]));
vercel = replaceOnce(vercel, '    && (git.repoId != null ? String(git.repoId) === "' + repositoryId
  + '" : git.org === "BigCorps" && git.repo === "MonitorIA");', '    && String(git.repoId) === "' + repositoryId + '";');

let coordinator = readSource("scripts/ci/release-web-production.mjs");
coordinator = coordinator.replaceAll(productionRepository, repository).replaceAll(productionRepositoryId, repositoryId);
coordinator = replaceOnce(coordinator, 'name: "monitoria"', 'name: "' + projectName + '"');
coordinator = replaceOnce(coordinator, "result.id !== projectId || result.autoAssignCustomDomains !== false",
  'result.id !== projectId || result.name !== "' + projectName + '" || result.link?.type !== "github"\n'
  + '        || String(result.link.repoId) !== "' + repositoryId + '" || result.autoAssignCustomDomains !== false');

let releaseWorkflow = readSource(".github/workflows/release-web-production.yml");
releaseWorkflow = releaseWorkflow.replaceAll(productionRepository, repository)
  .replaceAll("monitoria-vercel-production", "monitoria-ci-lab-release")
  .replaceAll("monitoria-web-production", "monitoria-ci-lab-release")
  .replaceAll("MONITORIA_WEB_RELEASE_ENABLED", "MONITORIA_CI_LAB_RELEASE_ENABLED")
  .replaceAll("MONITORIA_VERCEL_", "MONITORIA_CI_LAB_VERCEL_");
releaseWorkflow = replaceOnce(releaseWorkflow, "github.event.workflow_run.workflow_id == 353486082",
  "github.event.workflow_run.path == '.github/workflows/validate-web.yml'");

const productionWorkflow = readSource(".github/workflows/validate-web.yml");
const reporter = productionWorkflow.match(/^  publish-sha:\n[\s\S]+$/m)?.[0];
if (!reporter) throw Error("Production SHA reporting job not found");
const labWorkflow = fixture("validate-web.yml") + reporter.replaceAll(productionRepository, repository);

const files = {
  ".github/workflows/validate-web.yml": labWorkflow,
  ".github/workflows/release-web-production.yml": releaseWorkflow,
  "scripts/ci/verify-web-qualification.mjs": verifier,
  "scripts/ci/release-web-production.mjs": coordinator,
  "scripts/ci/vercel-production.mjs": vercel,
  "scripts/ci/web-change-scope.mjs": readSource("scripts/ci/web-change-scope.mjs"),
  "vercel.json": JSON.stringify({
    git: { deploymentEnabled: false },
    installCommand: "node --version",
    buildCommand: "npm run build",
    outputDirectory: "public",
  }, null, 2) + "\n",
  "package.json": JSON.stringify({
    name: projectName, private: true, engines: { node: "22.x" },
    scripts: { build: "node scripts/ci/verify-web-qualification.mjs" },
  }, null, 2) + "\n",
  "public/index.html": fixture("index.html"),
};

const forbidden = [productionRepository, productionRepositoryId, productionProjectId, "353486082",
  "monitoria.cam", "monitoria.bigcorps.com.br", "MONITORIA_WEB_RELEASE_ENABLED", "MONITORIA_VERCEL_RELEASE_TOKEN"];
for (const [file, body] of Object.entries(files)) {
  if (forbidden.some(value => body.includes(value))) throw Error("Production identity still present: " + file);
}

const output = resolve(destination);
mkdirSync(output);
for (const [file, body] of Object.entries(files)) {
  const path = join(output, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body, { flag: "wx" });
}
console.log("Lab fixture created from " + sourceSha + " at " + output);
