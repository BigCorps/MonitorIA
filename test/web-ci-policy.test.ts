import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import test from "node:test";
import { shouldQualifyWeb, shouldSkipVercel, webScope } from "../scripts/ci/web-change-scope.mjs";
import { verifyProductionQualification } from "../scripts/ci/verify-web-qualification.mjs";

const read = (path: string) => readFileSync(new URL(path, new URL("../", import.meta.url)), "utf8");

test("web qualification covers every legacy prebuild test once and the default build keeps its fallback", () => {
  const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
  const fullGlob = scripts.test.match(/^node --import tsx --test (test\/.+)$/)?.[1];
  assert.ok(fullGlob);
  const coveredByQualification = new Set(globSync(fullGlob));
  const fallback = scripts["test:build-fallback"].split(" && ").map(command => {
    const script = command.match(/^npm run (test:[\w-]+)$/)?.[1];
    return script ? scripts[script] : command;
  }).flatMap(command => {
    assert.match(command, /^node --import tsx --test /);
    return command.substring("node --import tsx --test ".length).split(" ");
  });
  assert.equal(fallback.length, 62);
  assert.ok(fallback.includes("test/vmpay-credential-setup.test.ts"));
  assert.equal(new Set(fallback).size, fallback.length);
  for (const file of fallback) assert.ok(coveredByQualification.has(file), file);
  assert.match(scripts.prebuild, /^npm run prepare:web && npm run test:build-fallback$/);
  assert.match(scripts["prepare:web"], /vendor-ffmpeg\.mjs && node scripts\/vendor-pdv-decoder\.mjs$/);
  assert.equal(scripts["build:from-prepared"], "next build && npm run postbuild");
});

test("the Vercel build requires independently verified Actions evidence for protected main", async () => {
  const sha = "a".repeat(40);
  const differentSha = "b".repeat(40);
  const repository = { id: 1315024254 };
  const main = { protected: true, commit: { sha } };
  const run = {
    id: 123, run_attempt: 2, head_sha: sha, event: "push", head_branch: "main",
    status: "completed", conclusion: "success", path: ".github/workflows/validate-web.yml",
    workflow_id: 353486082, head_repository: repository, repository,
  };
  const steps = [
    "Checkout the candidate SHA", "Setup Node.js 22", "Record toolchain", "Install and audit cached package integrity",
    "Setup Python for the ONNX test", "Install real-media test dependencies",
    "Verify and prepare web components and all test profiles", "TypeScript check",
    "Full suite with all real-media and Docker profiles", "Python private audit client",
    "Native PostgreSQL 17.6 Avisos financial and security regressions",
    "Production build with the verified components", "Record the qualified source",
  ].map(name => ({ name, conclusion: "success" }));
  const job = { name: "MonitorIA Web Review", head_sha: sha, run_id: 123, conclusion: "success", steps };
  const reporter = {
    name: "Publish production qualification status", head_sha: sha, run_id: 123, conclusion: "success",
    steps: [{ name: "Report success for the exact SHA", conclusion: "success" }],
  };
  const status = { context: "monitoria/web-production-sha", state: "success",
    target_url: "https://github.com/BigCorps/MonitorIA/actions/runs/123", creator: { login: "github-actions[bot]" } };
  function github(candidate = [run], recordedJobs = [job, reporter], branch = main,
    statusResponse: unknown = { sha, statuses: [status] }): typeof fetch {
    return async (input, options) => {
      assert.ok(input instanceof URL);
      assert.equal(input.origin, "https://api.github.com");
      assert.equal(options?.redirect, "error");
      assert.equal(input.pathname.startsWith("/repos/BigCorps/MonitorIA/"), true);
      if (input.pathname.endsWith("/branches/main")) return Response.json(branch);
      if (input.pathname.endsWith("/actions/workflows/validate-web.yml/runs")) {
        assert.equal(input.searchParams.get("head_sha"), sha);
        assert.equal(input.searchParams.get("branch"), "main");
        assert.equal(input.searchParams.has("event"), false);
        return Response.json({ workflow_runs: candidate });
      }
      if (input.pathname === `/repos/BigCorps/MonitorIA/commits/${sha}/status`) {
        return Response.json(statusResponse);
      }
      assert.ok(input.pathname.endsWith("/actions/runs/123/attempts/2/jobs"), input.pathname);
      return Response.json({ jobs: recordedJobs });
    };
  }
  assert.equal(await verifyProductionQualification(sha, github()), 123);
  const minimalStatus = { context: status.context, state: status.state, target_url: status.target_url };
  for (const response of [{ statuses: [minimalStatus] }, { sha, statuses: [minimalStatus] }, { statuses: [status] }]) {
    assert.equal(await verifyProductionQualification(sha, github([run], [job, reporter], main, response)), 123);
    await assert.rejects(verifyProductionQualification(sha, github([run], [job], main, response)), /was not reported/);
  }
  const manual = [{ ...run, event: "workflow_dispatch" }];
  await assert.rejects(verifyProductionQualification(sha, github(manual)), /did not verify the protected main/);
  const manualJob = { ...job, steps: [...steps, { name: "Check the requalification target", conclusion: "success" }] };
  assert.equal(await verifyProductionQualification(sha, github(manual, [manualJob, reporter]), 123), 123);
  await assert.rejects(verifyProductionQualification(sha, github(), 456), /No completed/);
  await assert.rejects(verifyProductionQualification(sha, github([run], [job])), /was not reported/);
  await assert.rejects(verifyProductionQualification(sha, github([{ ...run, event: "workflow_dispatch" }], [{ ...job, steps: [] }, reporter])), /without all qualification steps/);
  await assert.rejects(verifyProductionQualification(sha, github([], [])), /No completed web qualification/);
  for (const changed of [
    { head_sha: differentSha }, { event: "pull_request" }, { head_branch: "staging" },
    { event: "workflow_dispatch", head_branch: "perf/phase2-2b-web-ci" },
    { conclusion: "failure" }, { workflow_id: 42 }, { head_repository: { id: 42 } },
  ]) {
    await assert.rejects(verifyProductionQualification(sha, github([{ ...run, ...changed }])), /No completed web qualification/);
  }
  await assert.rejects(verifyProductionQualification(sha, github([run], [{ ...job, steps: [] }])), /without all qualification steps/);
  const skipped = steps.map(step => step.name.startsWith("Full suite") ? { ...step, conclusion: "skipped" } : step);
  await assert.rejects(verifyProductionQualification(sha, github([run], [{ ...job, steps: skipped }])), /without all qualification steps/);
  const skippedAudit = steps.map(step => step.name === "Python private audit client" ? { ...step, conclusion: "skipped" } : step);
  await assert.rejects(verifyProductionQualification(sha, github([run], [{ ...job, steps: skippedAudit }, reporter])), /without all qualification steps/);
  await assert.rejects(verifyProductionQualification(sha, github([run], [job], { ...main, protected: false })), /protected main SHA/);
  await assert.rejects(verifyProductionQualification(sha, github([run], [job], { ...main, commit: { sha: differentSha } })), /protected main SHA/);
  // A historical successful job cannot hide withdrawn, missing or unrelated
  // current qualification. Never promote on a homonymous status alone.
  for (const response of [
    { sha, statuses: [] }, { sha: differentSha, statuses: [status] },
    { sha, statuses: [{ ...status, state: "pending" }] },
    { sha, statuses: [{ ...status, state: "failure" }] },
    { sha, statuses: [{ ...status, state: "error" }] },
    { sha, statuses: [{ ...status, target_url: "https://github.com/BigCorps/MonitorIA/actions/runs/456" }] },
    { sha, statuses: [{ ...status, creator: { login: "other" } }] },
    { sha, statuses: [{ ...status, context: "Vercel" }] },
    { sha, statuses: [status, status] }, { sha }, null,
  ]) {
    await assert.rejects(verifyProductionQualification(sha, github([run], [job, reporter], main, response)), /current exact-SHA GitHub qualification status/);
  }
});

test("qualification runs for code, test and workflow changes while documentation and binaries stay outside web deployment", () => {
  assert.deepEqual(webScope(["AGENTS.md", "docs/operations/report.md"]), { qualify: false, deploy: false });
  assert.deepEqual(webScope(["test/pdv-sale-evidence-independence.test.ts"]), { qualify: true, deploy: false });
  assert.deepEqual(webScope([".github/workflows/validate-web.yml"]), { qualify: true, deploy: false });
  assert.deepEqual(webScope(["agent/native/desktop-host.c"]), { qualify: false, deploy: false });
  assert.deepEqual(webScope(["agent/src/vip-mosaic/layout.ts"]), { qualify: true, deploy: true });
  assert.deepEqual(webScope(["agent/src/v107/rtmp-capability.ts"]), { qualify: true, deploy: true });
  assert.deepEqual(webScope(["docs/report.md", "package-lock.json"]), { qualify: true, deploy: true });
  assert.deepEqual(webScope(["app/ajuda/page.tsx"]), { qualify: true, deploy: true });
});

test("Vercel skips technical branches and unchanged or documentation-only deployable trees", () => {
  const base = "1".repeat(40);
  const head = "2".repeat(40);
  const compare = (previous: string, candidate: string) => {
    assert.equal(previous, base);
    assert.equal(candidate, head);
    return ["docs/report.md"];
  };
  assert.equal(shouldSkipVercel({ branch: "perf/phase2-2b-web-ci", base, head }, () => ["app/page.tsx"]), true);
  assert.equal(shouldSkipVercel({ branch: "main", base, head, published: base }, compare), true);
  assert.equal(shouldSkipVercel({ branch: "main", base, head }), false);
  assert.equal(shouldSkipVercel({ branch: "staging", base, head }, () => []), true);
  assert.equal(shouldSkipVercel({ branch: "staging", base, head }, () => ["app/page.tsx"]), false);
  assert.equal(shouldSkipVercel({ branch: "", base, head }, compare), false);
  assert.equal(shouldSkipVercel({ branch: "main", base: "", head }), false);
  assert.equal(shouldSkipVercel({ branch: "main", base, head }, () => { throw Error("unavailable base"); }), false);
});

test("main qualifies the pending production diff even when the push only edits docs", () => {
  const published = "a".repeat(40);
  const base = "b".repeat(40);
  const head = "c".repeat(40);
  const context = { event: "push", published, base, head };
  const pending = (from: string, to: string) => {
    assert.equal(to, head);
    return from === published ? ["app/page.tsx", "docs/runbook.md"] : ["docs/runbook.md"];
  };
  assert.equal(shouldQualifyWeb(context, pending), true);
  assert.equal(shouldSkipVercel({ ...context, branch: "main" }, pending), false);
  assert.equal(shouldQualifyWeb({ ...context, published: base }, pending), false);
  assert.equal(shouldQualifyWeb({ ...context, event: "pull_request" }, pending), false);
  assert.equal(shouldQualifyWeb({ ...context, event: "workflow_dispatch", published: base }, pending), true);
  assert.equal(shouldQualifyWeb({ ...context, published: undefined }), true);
});

test("only an exact successful main qualification reports the production commit status", () => {
  const workflow = read(".github/workflows/validate-web.yml");
  const [qualification, publish] = workflow.split("\n  publish-sha:\n");
  assert.ok(publish);
  assert.match(qualification, /test "\$\(git rev-parse HEAD\)" = "\$GITHUB_SHA"/);
  const beforeFocal = qualification.indexOf("      - name: Run focused visual regressions");
  const beforeFull = qualification.indexOf("      - name: Full suite with all real-media and Docker profiles");
  assert.ok(beforeFocal >= 0 && beforeFull > beforeFocal);
  const focal = qualification.slice(beforeFocal, beforeFull);
  assert.match(focal, /if: steps\.visual\.outputs\.visual == 'true'/);
  assert.match(focal, /node --import tsx --test test\/web-ci-visual-fast-track\.test\.ts test\/web-ci-pr-tree-reuse\.test\.ts/);
  assert.equal(focal.split("grep -Fx '# skipped 0'").length, 2);
  assert.ok(qualification.indexOf("Check visual candidate scope") < qualification.indexOf("run: npm ci"));
  const fullQualification = qualification.slice(0, beforeFocal) + qualification.slice(beforeFull);
  const steps = [
    "npm run prepare:web", "bash scripts/ci/web-test-assets.sh", "npm test | tee",
    "grep -Fx '# skipped 0'", "python3 -m unittest discover -s test -p 'video_audit*_test.py' -v",
    "grep -E '^Ran 21 tests in '", "grep -Fx 'OK'",
    "bash tests/avisos-postgres/run.sh", "npm run build:from-prepared",
    'echo "sha=$GITHUB_SHA" >> "$GITHUB_OUTPUT"',
  ];
  let previous = -1;
  for (const step of steps) {
    const current = fullQualification.indexOf(step);
    assert.ok(current > previous, step);
    assert.equal(fullQualification.lastIndexOf(step), current, step);
    previous = current;
  }
  assert.doesNotMatch(qualification, /continue-on-error|statuses: write/);
  assert.match(publish, /github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch'/);
  assert.match(publish, /github\.ref_protected/);
  assert.match(qualification, /Check the requalification target/);
  assert.match(qualification, /PUBLISHED_SHA: \$\{\{ steps\.production\.outputs\.sha \}\}/);
  assert.match(publish, /github\.ref == 'refs\/heads\/main'/);
  assert.match(publish, /needs\.validate-web\.result == 'success'/);
  assert.match(publish, /needs\.validate-web\.outputs\.qualified_sha == github\.sha/);
  assert.match(publish, /repos\/BigCorps\/MonitorIA\/statuses\/\$GITHUB_SHA/);
  assert.match(publish, /context=monitoria\/web-production-sha/);
  assert.doesNotMatch(publish, /actions\/checkout|continue-on-error|client_payload/);
});


test("web scope includes the direct and transitive Agent imports resolved by the web build", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const files = globSync(["app/**/*.{ts,tsx,js,mjs}", "src/**/*.{ts,tsx,js,mjs}",
    "next.config.ts", "scripts/eval-deepinfra-camera-sample.ts"], { cwd: root });
  const config = ts.readConfigFile(join(root, "tsconfig.json"), ts.sys.readFile);
  assert.equal(config.error, undefined);
  const { options } = ts.convertCompilerOptionsFromJson(config.config.compilerOptions, root);
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const file of files) {
    if (seen.has(file)) continue;
    seen.add(file);
    const absolute = join(root, file);
    for (const { fileName } of ts.preProcessFile(readFileSync(absolute, "utf8"), true, true).importedFiles) {
      const imported = ts.resolveModuleName(fileName, absolute, options, ts.sys).resolvedModule;
      if (!imported || imported.isExternalLibraryImport) continue;
      const path = relative(root, imported.resolvedFileName).split(sep).join("/");
      if (path.startsWith("../") || path.startsWith("node_modules/")) continue;
      if (path.startsWith("agent/")) {
        assert.deepEqual(webScope([path]), { qualify: true, deploy: true }, path);
        shared.add(path);
      }
      files.push(path);
    }
  }
  assert.ok(shared.has("agent/src/vip-mosaic/layout.ts"));
  assert.ok(shared.has("agent/src/v107/rtmp-capability.ts"));
});

test("the CI entry point walks the real Git diff through a failed web deployment and a following docs commit", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "monitoria-release-history-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "MonitorIA Test");
  git("config", "user.email", "ci@example.test");
  git("config", "commit.gpgsign", "false");
  const write = (path: string, value: string) => {
    mkdirSync(join(cwd, path, ".."), { recursive: true });
    writeFileSync(join(cwd, path), value);
  };
  const commit = (message: string) => {
    git("add", ".");
    git("commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  write("app/page.tsx", "published");
  const published = commit("published");
  write("app/page.tsx", "awaiting successful publication");
  const failed = commit("web build failed before reaching the alias");
  write("docs/runbook.md", "documentation");
  const docs = commit("docs");
  const scope = (base: string) => execFileSync(process.execPath, [
    fileURLToPath(new URL("../scripts/ci/web-change-scope.mjs", import.meta.url)), "ci", failed, docs, base,
  ], { cwd, encoding: "utf8", env: { ...process.env, GITHUB_EVENT_NAME: "push" } }).trim();
  assert.equal(scope(published), "qualify=true");
  assert.equal(scope(failed), "qualify=false");
});
