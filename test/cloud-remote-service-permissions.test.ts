import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("isolated remote RTMP authenticator is executable by its non-root systemd UID", () => {
  const bootstrap = readFileSync("infra/cloud-assisted/bootstrap-host.sh", "utf8");
  const render = readFileSync("infra/cloud-assisted/cloudctl.py", "utf8");
  const source = readFileSync("infra/cloud-assisted/write-source.py", "utf8");
  const gate = readFileSync("infra/cloud-assisted/remote-rtmp-gate.py", "utf8");
  assert.match(bootstrap, /install -o root -g root -m 0755 "\$TASK_SOURCE\/remote-rtmp-gate\.py"/);
  assert.match(render, /User=\{gate_id\}/);
  assert.match(render, /ExecStart=\/usr\/bin\/python3 \/usr\/local\/lib\/monitoria-cloud\/remote-rtmp-gate\.py/);
  assert.match(render, /ReadWritePaths=\{gate_state\}/);
  assert.match(source, /gatepath\.chown\(info\.pw_uid,info\.pw_gid\)/);
  assert.match(gate, /os\.fchmod\(handle\.fileno\(\), 0o600\)/);
  assert.doesNotMatch(bootstrap, /install -m 0700 "\$TASK_SOURCE\/remote-rtmp-gate\.py"/);
});
