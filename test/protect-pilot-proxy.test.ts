import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { proxy } from "../proxy";

test("the Casa Verde hostname serves only the preview pilot routes", async (context) => {
  const previous = process.env.VERCEL_ENV;
  context.after(() => {
    if (previous === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previous;
  });
  process.env.VERCEL_ENV = "preview";
  const request = (path: string, method = "GET") =>
    new NextRequest("https://monitoria-protect-casa-verde.vercel.app" + path, { method });
  for (const path of ["/", "/dashboard", "/api/cron/avisos", "/logo.png", "/_next/static/test.js"]) {
    assert.equal((await proxy(request(path))).status, 404, path);
  }
  assert.equal((await proxy(request("/api/protect/pilot/push"))).status, 404);
  assert.equal((await proxy(request("/api/protect/pilot/pair", "PUT"))).status, 404);
  for (const req of [request("/api/protect/pilot/pair"), request("/api/protect/pilot/pair", "POST"),
    request("/api/protect/pilot/push", "POST")]) {
    assert.equal((await proxy(req)).headers.get("x-middleware-next"), "1");
  }
  process.env.VERCEL_ENV = "production";
  assert.equal((await proxy(request("/api/protect/pilot/pair"))).status, 404);
  for (const host of ["monitoria-old-deployment.vercel.app", "vip.monitoria.cam"]) {
    for (const route of ["pair", "sync", "config"]) {
      const response = await proxy(new NextRequest(`https://${host}/api/protect/installation/${route}`));
      assert.equal(response.status, 404);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
    }
  }
  const oldCentral = await proxy(new NextRequest("https://monitoria-old-deployment.vercel.app/protect/central"));
  assert.equal(oldCentral.status, 404);
});
