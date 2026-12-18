import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const sha = /^[a-f0-9]{40}$/;
const documentation = /^(?:docs\/|[^/]+\.md$)/i;
const nativeOnly = /^(?:installer|packaging|agent)\//;
const sharedAgent = /^agent\/src\/(?:vip-mosaic|v107)\//;
const ciOnly = /^(?:\.github|test|tests)\//;

export function webScope(paths) {
  const deploy = paths.some(path => !documentation.test(path)
    && (!nativeOnly.test(path) || sharedAgent.test(path))
    && !ciOnly.test(path));
  const qualify = deploy || paths.some(path => ciOnly.test(path));
  return { deploy, qualify };
}

export function changedPaths(base, head) {
  if (!sha.test(base) || !sha.test(head)) throw new Error("Missing source identity");
  if (execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim() !== head) {
    throw new Error("Checkout differs from the candidate");
  }
  execFileSync("git", ["merge-base", "--is-ancestor", base, head], { stdio: "ignore" });
  return execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", base, head, "--"], {
    encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
  }).split("\0").filter(Boolean);
}

export function shouldSkipVercel({ branch, base, head }, pathsBetween = changedPaths) {
  // On a recognized git ref, block automatic previews outside staging.
  // Missing Git metadata is handled conservatively; Deployment Checks still guard production.
  if (branch && branch !== "main" && branch !== "staging") return true;
  if (!branch) return false;
  try {
    return !webScope(pathsBetween(base, head)).deploy;
  } catch {
    return false;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [mode, base, head] = process.argv.slice(2);
  if (mode === "vercel") {
    const skip = shouldSkipVercel({
      branch: process.env.VERCEL_GIT_COMMIT_REF,
      base: process.env.VERCEL_GIT_PREVIOUS_SHA ?? "",
      head: process.env.VERCEL_GIT_COMMIT_SHA ?? "",
    });
    console.log(skip ? "MonitorIA: deployment skipped" : "MonitorIA: deployment eligible for build");
    process.exitCode = skip ? 0 : 1;
  } else if (mode === "ci") {
    let qualify = true;
    try {
      qualify = webScope(changedPaths(base ?? "", head ?? "")).qualify;
    } catch {
      console.error("Unable to determine the full change scope. Running web qualification.");
    }
    console.log(`qualify=${qualify}`);
  } else {
    throw new Error("Expected ci or vercel");
  }
}
