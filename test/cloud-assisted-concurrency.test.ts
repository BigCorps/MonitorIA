import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { trialFlowFixture } from "./support/cloud-trial-flow";
import { cloudTrialCases, cloudMfaCases, cloudLocalCases } from "./support/cloud-trial-cases";
import { fixtureSql, uuid } from "./support/cloud-assisted-db.js";

// Opt-in disposable PostgreSQL, no production credentials, ports or host mounts.
// MONITORIA_TEST_DOCKER=true node --import tsx --test test/cloud-assisted-concurrency.test.ts
function docker(args: string[], input = "") {
  return new Promise<string>((resolve, reject) => {
    const child = spawn("docker", args, { stdio: ["pipe", "pipe", "pipe"] });
    let out = "",
      err = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve(out) : reject(new Error(err)),
    );
    child.stdin.end(input);
  });
}
test(
  "PostgreSQL concurrent requests/revisions and sequential cloud migrations with real trial engines, MFA and isolation",
  { skip: process.env.MONITORIA_TEST_DOCKER !== "true", timeout: 180_000 },
  async () => {
    const name = `monitoria-cloud-test-${process.pid}`;
    const sql = (body: string) =>
      docker(
        [
          "exec",
          "-i",
          name,
          "psql",
          "-U",
          "postgres",
          "-v",
          "ON_ERROR_STOP=1",
          "-qtAX",
        ],
        `set "test.role"='service_role';\n${body}`,
      );
    try {
      await docker([
        "run",
        "--detach",
        "--rm",
        "--name",
        name,
        "-e",
        "POSTGRES_HOST_AUTH_METHOD=trust",
        "postgres:17-alpine",
      ]);
      // Readiness polling is bounded and only targets this disposable container.
      let available = false;
      for (let attempt = 0; attempt < 30; attempt++) {
        try {
          await docker([
            "exec",
            name,
            "pg_isready",
            "-h",
            "127.0.0.1",
            "-U",
            "postgres",
          ]);
          available = true;
          break;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
      assert.equal(available, true, "disposable postgres did not start");
      await sql(fixtureSql);
      await sql(readFileSync(new URL("../supabase/migrations/20260801170510_mfa_rls_enforcement.sql", import.meta.url), "utf8").split("do $$")[0]);
      for (const file of [
        "20260801184215_trial_readiness_and_eligibility.sql",
        "20260828195500_repair_pairing_preserves_cameras.sql",
        "20261114231034_cloud_assisted_onboarding.sql",
        "20261114233907_cloud_assisted_gateway_qualification.sql",
        "20261115152517_cloud_assisted_trial_tracking_mfa_fix.sql",
      ])
        await sql(
          readFileSync(
            new URL(`../supabase/migrations/${file}`, import.meta.url),
            "utf8",
          ),
        );
      await sql(
        `insert into public.sites values('${uuid(101)}','${uuid(10)}','Outro local A')`,
      );
      const attempts = await Promise.allSettled(
        Array.from({ length: 12 }, (_, n) =>
          sql(
            `select public.request_cloud_assisted_onboarding('${uuid(1)}','${uuid(n % 2 ? 100 : 101)}','cloud_assisted','rtsp','${uuid(300)}')->>'id'`,
          ),
        ),
      );
      const accepted = attempts
        .filter((x) => x.status === "fulfilled")
        .map((x) => x.value.trim());
      const rejected = attempts.filter((x) => x.status === "rejected");
      assert.equal(accepted.length, 6);
      assert.equal(rejected.length, 6);
      assert.equal(new Set(accepted).size, 1);
      assert.ok(
        rejected.every((x) => /idempotency_conflict/.test(String(x.reason))),
      );
      const id = accepted[0];
      const operations = await Promise.allSettled(
        Array.from({ length: 6 }, () =>
          sql(
            `select public.manage_cloud_assisted_onboarding('${id}','${uuid(3)}',0,'diagnose')->>'revision'`,
          ),
        ),
      );
      assert.equal(
        operations.filter((x) => x.status === "fulfilled").length,
        1,
      );
      assert.ok(
        operations
          .filter((x) => x.status === "rejected")
          .every((x) => /revision_conflict/.test(String(x.reason))),
      );
      assert.equal(
        (
          await sql("select count(*) from public.cloud_assisted_requests")
        ).trim(),
        "1",
      );
      // Fresh business state in the SAME disposable database after concurrency.
      await sql("delete from public.cloud_assisted_requests;");
      await sql(trialFlowFixture);
      await sql(cloudTrialCases);
      await sql(cloudMfaCases);
      await sql(cloudLocalCases);
    } finally {
      await docker(["rm", "--force", name]).catch(() => {});
    }
  },
);
