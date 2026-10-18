import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const installer = await readFile(new URL("../packaging/linux/install-v104.sh", import.meta.url), "utf8");
const helper = installer.match(/run_as_service_user\(\) \{[\s\S]*?\n\}/)?.[0];
assert.ok(helper);

for (const tool of ["runuser", "sudo"]) {
  test(`Linux installer forwards pairing arguments and failures with only ${tool} available`, { skip: process.platform === "win32" }, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "monitoria-service-user-"));
    try {
      await writeFile(path.join(root, tool), '#!/bin/bash\nprintf "%s\\n" "$@"\nexit "${PROBE_EXIT:-0}"\n', { mode: 0o755 });
      const script = `set -eu\nSERVICE_USER=monitoria\ndie() { exit 90; }\n${helper}\nrun_as_service_user '/opt/monitoria/monitoria-agent' pair --code '1234 5678'`;
      const result = spawnSync("/bin/bash", ["-c", script], { env: { PATH: root, NODE_ENV: "test" }, encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.stdout.trimEnd().split("\n"), ["-u", "monitoria", ...(tool === "runuser" ? ["--"] : []), "/opt/monitoria/monitoria-agent", "pair", "--code", "1234 5678"]);
      const failure = spawnSync("/bin/bash", ["-c", script], { env: { PATH: root, NODE_ENV: "test", PROBE_EXIT: "23" }, encoding: "utf8" });
      assert.equal(failure.status, 23, "pairing failure must propagate to the existing retry flow");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

const rollback = installer.match(/rollback_if_needed\(\) \{[\s\S]*?\n\}/)?.[0];
assert.ok(rollback);
for (const failurePoint of ["copy", "start", "stop", "health", "none"]) {
  test(`Linux rollback ${failurePoint === "none" ? "cleans backup after restoration" : `retains backup after ${failurePoint} failure`}`, { skip: process.platform === "win32" }, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "monitoria-rollback-"));
    try {
      const script = `
set -eu
PREFIX="$PROBE_ROOT/installed"
BACKUP_DIR="$PROBE_ROOT/backup"
UNIT_PATH="$PROBE_ROOT/unit"
UNIT_NAME=monitoria-agent.service
ROLLBACK_ARMED=1
mkdir -p "$BACKUP_DIR/monitoria" "$PREFIX"
printf old > "$BACKUP_DIR/monitoria/monitoria-agent"
printf new > "$PREFIX/monitoria-agent"
systemctl() {
  if [[ "$1" == "$FAILURE_POINT" ]]; then return 23; fi
  return 0
}
cp() {
  if [[ "$FAILURE_POINT" == copy ]]; then return 23; fi
  command cp "$@"
}
run_as_service_user() {
  [[ "$FAILURE_POINT" != health ]]
}
sleep() { :; }
${rollback}
trap rollback_if_needed EXIT
exit 41
`;
      const result = spawnSync("/bin/bash", ["-c", script], { env: { ...process.env, PROBE_ROOT: root, FAILURE_POINT: failurePoint }, encoding: "utf8" });
      assert.equal(result.status, 41, "original upgrade error must remain visible");
      if (failurePoint === "none") {
        await assert.rejects(readFile(path.join(root, "backup", "monitoria", "monitoria-agent")), { code: "ENOENT" });
        assert.equal(await readFile(path.join(root, "installed", "monitoria-agent"), "utf8"), "old");
      } else {
        assert.equal(await readFile(path.join(root, "backup", "monitoria", "monitoria-agent"), "utf8"), "old");
        assert.match(result.stderr, /restauração automática não foi concluída/);
        assert.ok(result.stderr.includes(path.join(root, "backup")));
        if (failurePoint === "stop") assert.equal(await readFile(path.join(root, "installed", "monitoria-agent"), "utf8"), "new");
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
