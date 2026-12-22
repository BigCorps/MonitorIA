import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("only canonical, authenticated machine paths can skip browser sessions", () => {
  const source = readFileSync("proxy.ts", "utf8").split("matcher: [")[1]!;
  const path = new RegExp("^" + JSON.parse(source.trim().split("\n")[0]!.trim().slice(0,-1)) + "$");
  const host = new RegExp("^" + JSON.parse(source.match(/type: "host", value: ("[^"]+")/)![1]!) + "$");
  assert.ok(source.includes('source: "/api/:path*", missing:'));
  const crons = JSON.parse(readFileSync("vercel.json","utf8")).crons as {path:string}[];
  for (const p of crons.map(c=>c.path).filter(p=>p.startsWith("/api/cron/"))) {
    assert.equal(path.test(p),false,p);
    assert.match(readFileSync("app"+p+"/route.ts","utf8"),/CRON_SECRET/);
  }
  for (const p of ["/api/agent/heartbeat","/api/agent/v103/operational-config","/api/agent/inference-profile","/api/agent/config","/api/agent/v2/clips/pending","/api/agent/pdv/sale-clips/pending"]) {
    assert.equal(path.test(p),false);
    assert.match(readFileSync("app"+p+"/route.ts","utf8"),/await authenticateAgent\(/);
  }
  for (const p of ["/api/internal/inference-ordinary","/api/agent/heartbeat/other","/dashboard","/api/agent/pair","/api/agent/config/other","/api/cron/new","/api/internal/pdv/phase2d-shadow","/api/protect/pilot/pair"]) assert.ok(path.test(p),p);
  assert.ok(host.test("monitoria.cam"));
  for (const h of ["vip.monitoria.cam","monitoria-protect-casa-verde.vercel.app","monitoriaXcam","monitoria.cam.invalid"]) assert.ok(!host.test(h));
});
