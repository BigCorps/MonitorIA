import test from "node:test";
import assert from "node:assert/strict";
import {
  createCloudAssistedGateway,
  cloudGatewayEnabled,
} from "../src/cloud-assisted/dual-route-gateway.js";
import { publicRequest } from "../src/cloud-assisted/contract.js";
import { assistedDb, uuid } from "./support/cloud-assisted-db.js";
const intake = {
  contractVersion: "onboarding-dual-route.v1",
  route: "cloud_assisted",
  systemKind: "vms",
  notes: "password=never-send",
  cameraCount: 6,
};
test("gateway flag defaults off, never sends intake/credentials and maps evidence conservatively", async () => {
  const calls: { input: unknown; init?: RequestInit }[] = [];
  let state = "diagnosticando",
    image: string | null = null,
    live = false;
  const fetcher: typeof fetch = async (input, init) => {
    calls.push({ input, init });
    return Response.json(
      init?.method === "POST"
        ? { ok: true, receipt: { id: uuid(3) } }
        : {
            ok: true,
            requests: [
              {
                id: uuid(3),
                siteId: uuid(100),
                state,
                updatedAt: "2026-11-15T00:00:00Z",
                firstImageAt: image,
                readiness: { ready: live, checkedAt: null },
              },
            ],
          },
    );
  };
  const opts = { siteId: uuid(100), idempotencyKey: uuid(300), fetcher };
  assert.equal(cloudGatewayEnabled(undefined), false);
  const off = createCloudAssistedGateway(opts);
  assert.equal(await off.getStatus(), null);
  assert.equal((await off.submit(intake)).kind, "rejected");
  assert.equal(calls.length, 0);
  const gateway = createCloudAssistedGateway({ ...opts, enabled: true });
  const submitted = await gateway.submit(intake);
  assert.equal(submitted.kind, "registered");
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
    siteId: uuid(100),
    mode: "vms_assisted",
    protocol: "other",
  });
  assert.ok(!JSON.stringify(calls).includes("never-send"));
  assert.equal((await gateway.getStatus())?.state, "requested");
  state = "validando";
  assert.equal((await gateway.getStatus())?.state, "connecting");
  image = "2026-11-15T00:00:00Z";
  assert.equal((await gateway.getStatus())?.state, "first_image");
  state = "pronto";
  assert.equal((await gateway.getStatus())?.state, "first_image");
  live = true;
  assert.equal((await gateway.getStatus())?.state, "ready");
  image = null;
  assert.equal((await gateway.getStatus())?.state, "connecting");
});
test("gateway uses real SQL queue and operator qualification preserves original idempotency", async () => {
  const db = await assistedDb();
  try {
    const fetcher: typeof fetch = async (_input, init) => {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        const row = (
          await db.query<{ r: { id: string; revision: number } }>(
            "select public.request_cloud_assisted_onboarding($1,$2,$3,$4,$5) r",
            [uuid(1), body.siteId, body.mode, body.protocol, uuid(300)],
          )
        ).rows[0].r;
        return Response.json({
          ok: true,
          receipt: { id: row.id, revision: row.revision },
        });
      }
      const rows = (
        await db.query<Record<string, unknown>>(
          "select * from public.cloud_assisted_requests",
        )
      ).rows;
      return Response.json({
        ok: true,
        requests: rows.map((r) => publicRequest(r, null, null)),
      });
    };
    const gateway = createCloudAssistedGateway({
      siteId: uuid(100),
      idempotencyKey: uuid(300),
      fetcher,
      enabled: true,
    });
    assert.equal((await gateway.submit(intake)).kind, "registered");
    const id = (
      await db.query<{ id: string }>(
        "select id from public.cloud_assisted_requests",
      )
    ).rows[0].id;
    await db.query(
      "select public.manage_cloud_assisted_onboarding($1,$2,0,'diagnose')",
      [id, uuid(3)],
    );
    await db.query(
      "select public.qualify_cloud_assisted_onboarding($1,$2,1,'rtmp')",
      [id, uuid(3)],
    );
    assert.equal((await gateway.submit(intake)).kind, "registered");
    const row = (
      await db.query<{ protocol: string; resolved_protocol: string }>(
        "select protocol,resolved_protocol from public.cloud_assisted_requests",
      )
    ).rows[0];
    assert.equal(row.protocol, "other");
    assert.equal(row.resolved_protocol, "rtmp");
    await db.query(
      "select public.manage_cloud_assisted_onboarding($1,$2,2,'prepare',null,null,null,$3)",
      [id, uuid(3), "d".repeat(64)],
    );
    await assert.rejects(
      () =>
        db.query(
          "select public.qualify_cloud_assisted_onboarding($1,$2,3,'rtsp')",
          [id, uuid(3)],
        ),
      /invalid_transition/,
    );
    assert.equal((await gateway.getStatus())?.state, "connecting");
  } finally {
    await db.close();
  }
});
