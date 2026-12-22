import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import type { SupabaseClient } from "@supabase/supabase-js";
register(new URL("./support/server-only-conditions.mjs", import.meta.url));
const { tryDecision, spansSale } = await import("../src/pdv-legal/decisions");

const fiscal = {
  registeredUnits: 3,
  cancelledUnits: 0,
  isReversed: false,
  hasPaymentRecord: true,
  revision: "a".repeat(64),
};
const frames = [1000, 7000, 13000, 19000].map((offsetMs) => ({ offsetMs }));
const images = frames.map((_, i) => ({
  dataUrl: "data:image/jpeg;base64," + Buffer.from([255, 216, 255, i, 255, 217]).toString("base64"),
  evidenceId: "private-" + i,
}));
const scope = {
  org: "private-org",
  camera: "private-camera",
  hash: "private-hash",
  clip: "private-clip",
  flow: "v4" as const,
  prior: 7,
  fiscal,
  frames,
  images,
  complete: true,
  duration: 20000,
};
const permit = {
  id: "00000000-0000-4000-8000-000000000001",
  mode: "route",
  rates: { input: 0.1, output: 0, cached: 0.01, write: 0.125 },
};
const usage = {
  input_tokens: 100,
  output_tokens: 10,
  total_tokens: 110,
  input_tokens_details: { cached_tokens: 10, cache_write_tokens: 5 },
  output_tokens_details: { reasoning_tokens: 0 },
};
type Question = { name: string; choices: { value: string }[] };
function reply(body: string, changes: Record<string, string> = {}) {
  const values: Record<string, string> = {
    count: "3",
    visibility: "clear",
    first: "1",
    last: "4",
    first_count: "3",
    last_count: "3",
    first_kind: "produce",
    last_kind: "produce",
    ...changes,
  };
  return {
    model: "gpt-6-luna",
    usage,
    answers: JSON.parse(body).questions.map((q: Question) => ({
      type: "choice",
      name: q.name,
      choice: values[q.name],
      confidence: 1,
      probabilities: q.choices.map(({ value }) => ({ value, probability: Number(value === values[q.name]) })),
    })),
  };
}
test("sale coverage includes both edges, middle and distributed samples", () => {
  assert.ok(
    spansSale(
      [1, 10, 20, 30, 40, 50, 59].map((n) => n * 1000),
      60000,
    ),
  );
  assert.ok(
    spansSale(
      [5, 35, 65, 95, 125, 155, 185, 197].map((n) => n * 1000),
      200000,
    ),
  );
  assert.ok(!spansSale([1, 2, 3, 4], 20000));
  assert.ok(!spansSale([1, 2000, 10000, 19999], 20000));
});
test("private pilot, blind choice, corroboration, fallback and accounting", async (t) => {
  const oldKey = process.env.OPENAI_API_KEY,
    oldFlag = process.env.PDV_DECISIONS_ENABLED;
  t.after(() => {
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
    if (oldFlag === undefined) delete process.env.PDV_DECISIONS_ENABLED;
    else process.env.PDV_DECISIONS_ENABLED = oldFlag;
  });
  process.env.OPENAI_API_KEY = "fake";
  delete process.env.PDV_DECISIONS_ENABLED;
  let calls = 0,
    reservations = 0,
    mode = "route",
    denied = false,
    revoked = false,
    expired = false;
  const writes: Record<string, unknown>[] = [];
  const db = {
    rpc: (_: string, args: { p_run: string | null }) => ({
      abortSignal: async () => {
        reservations++;
        return {
          data:
            denied || (args.p_run && revoked) ? { denied: true } : args.p_run && expired ? null : { ...permit, mode },
        };
      },
    }),
    from: () => ({
      update: (row: Record<string, unknown>) => {
        writes.push(row);
        return {
          eq() {
            return this;
          },
          abortSignal() {
            return this;
          },
          select() {
            return this;
          },
          maybeSingle: async () => ({ data: permit }),
        };
      },
    }),
  } as unknown as SupabaseClient;
  let response = (body: string) => Response.json(reply(body));
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    calls++;
    assert.equal(url, "https://api.openai.com/v1/decisions");
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal);
    const body = String(options.body);
    requests.push(body);
    assert.doesNotMatch(body, /private-|registeredUnits|candidateCount|fake|revision/);
    return response(body);
  });
  assert.equal(await tryDecision(db, scope), null);
  process.env.PDV_DECISIONS_ENABLED = "true";
  for (const delta of [
    { prior: 3 },
    { fiscal: { ...fiscal, cancelledUnits: 1 } },
    { fiscal: { ...fiscal, isReversed: true } },
    { fiscal: { ...fiscal, hasPaymentRecord: false } },
    { images: [images[0]!, images[0]!, ...images.slice(2)] },
    { images: images.map((i) => ({ ...i, dataUrl: "https://invalid/" })) },
  ]) {
    assert.equal(await tryDecision(db, { ...scope, ...delta }), null);
  }
  assert.equal(reservations, 0);
  denied = true;
  assert.equal((await tryDecision(db, scope))?.active, false);
  assert.equal(calls, 0);
  denied = false;
  const hit = await tryDecision(db, scope);
  assert.equal(hit?.accepted, 3);
  assert.equal(hit?.snapshots.length, 2);
  await hit?.compare(null);
  const usd = (i: number) => (writes[i]!.metrics as { estimatedCostUsd: number }).estimatedCostUsd;
  assert.ok(Math.abs(usd(0) - 0.000009225) < 1e-14); // 85 normal + 10 reads + 5 writes, free output
  assert.equal((writes[1]!.comparison as { lunaAvoided: number }).lunaAvoided, 0);
  await hit?.compare(null, null, 2);
  assert.equal((writes[2]!.comparison as { lunaAvoided: number }).lunaAvoided, 0);
  await hit?.compare(null, null, 3);
  assert.equal((writes[3]!.comparison as { lunaAvoided: number }).lunaAvoided, 1);
  assert.equal((await tryDecision(db, { ...scope, fiscal: { ...fiscal, registeredUnits: 9 } }))?.accepted, null);
  assert.equal(requests[0], requests[1]);
  const original = response;
  // A choice distribution is not a confidence score. Zero output tokens are valid.
  const scored = (body: string, confidence: number, selected: number) => {
    const sample = reply(body);
    const a = sample.answers[0]!;
    a.confidence = confidence;
    a.probabilities[0]!.probability = selected;
    a.probabilities[1]!.probability = 1 - selected;
    return Response.json({ ...sample, usage: { ...usage, output_tokens: 0, total_tokens: 100 } });
  };
  mode = "compare";
  response = (b) => scored(b, 0.99, 0.95);
  const compared = await tryDecision(db, scope);
  assert.equal(compared?.accepted, null);
  assert.equal((writes.at(-1)!.metrics as { reason: string }).reason, "compare");
  await compared?.compare(3);
  assert.equal((writes.at(-1)!.comparison as { agrees: boolean }).agrees, true);
  for (const [confidence, selected, rejection] of [
    [0.97, 0.99, "low_confidence:visibility"],
    [0.99, 0.4, "invalid_distribution"],
    [0.99, 0.5, "invalid_distribution"],
  ] as const) {
    response = (b) => scored(b, confidence, selected);
    assert.equal((await tryDecision(db, scope))?.accepted, null);
    assert.equal((writes.at(-1)!.metrics as { rejection: string }).rejection, rejection);
  }
  mode = "route";
  for (const input_tokens of [272000, 272001]) {
    const index = writes.length;
    response = (b) =>
      Response.json({ ...reply(b), usage: { ...usage, input_tokens, total_tokens: input_tokens + 10 } });
    await tryDecision(db, scope);
    const expected = (((input_tokens - 15) * 0.1 + 0.1 + 0.625) * (input_tokens === 272000 ? 1 : 2)) / 1e6;
    assert.ok(Math.abs(usd(index) - expected) < 1e-14);
  }
  response = original;
  for (const flow of ["counter", "overdue", "joint", "multipart", "multipart_overdue", "context"] as const)
    assert.equal((await tryDecision(db, { ...scope, flow }))?.accepted ?? null, flow === "context" ? null : 3);
  mode = "compare";
  assert.equal((await tryDecision(db, { ...scope, flow: "context" }))?.accepted, null);
  assert.equal((await tryDecision(db, scope))?.accepted, null);
  mode = "route";
  revoked = true;
  assert.equal((await tryDecision(db, scope))?.active, false);
  revoked = false;
  expired = true;
  const released = await tryDecision(db, scope);
  assert.equal(released?.active, true);
  assert.equal(released?.accepted, null);
  expired = false;
  assert.equal(await tryDecision(db, { ...scope, complete: false }), null);
  for (const change of [
    { visibility: "occlusion" },
    { visibility: "personal" },
    { visibility: "ambiguous" },
    { visibility: "insufficient" },
    { count: "inconclusive" },
    { last_count: "2" },
    { last: "1" },
    { last_kind: "packaged_item" },
  ] as Record<string, string>[]) {
    response = (b) => Response.json(reply(b, change));
    assert.equal((await tryDecision(db, scope))?.accepted, null);
  }
  for (const bad of [
    () => new Response(null, { status: 429 }),
    () => new Response("x".repeat(65537)),
    () => {
      throw new DOMException("", "TimeoutError");
    },
    (b: string) => Response.json({ ...reply(b), usage: { ...usage, total_tokens: 5 } }),
    (b: string) => Response.json({ ...reply(b), answers: [] }),
    (b: string) => Response.json({ ...reply(b), model: "invalid" }),
  ]) {
    const before: number = calls;
    response = bad;
    assert.equal((await tryDecision(db, scope))?.accepted, null);
    assert.equal(calls, before + 1);
  }
  assert.doesNotMatch(JSON.stringify(writes), /private-|data:image|fake/);
});

test("multipart V4 uses the real review transition and preserves both paid fallbacks", async (t) => {
  const { runMultipartV4 } = await import("../src/pdv-legal/multipart-v4");
  const { multipartManifest } = await import("../src/pdv-legal/multipart-v4-policy");
  const sharp = (await import("sharp")).default;
  const org = crypto.randomUUID(),
    camera = crypto.randomUUID(),
    zone = crypto.randomUUID(),
    agent = crypto.randomUUID();
  const saved = { ...process.env };
  t.after(() => {
    process.env = saved;
  });
  Object.assign(process.env, {
    OPENAI_API_KEY: "fake",
    PDV_DECISIONS_ENABLED: "true",
    PDV_V4_MULTIPART_ORGANIZATIONS: org,
  });
  const base = Date.now();
  const at = (n: number) => new Date(base - 300000 + n * 1000).toISOString();
  const boundary = [at(0), at(180), at(200)];
  const rows = [0, 1].map((i) => ({
    organization_id: org,
    id: crypto.randomUUID(),
    camera_id: camera,
    agent_id: agent,
    zone_id: zone,
    branch_code: "1",
    terminal_id: "ABCDEF123456",
    sale_id: "private-sale",
    part_count: 2,
    part_index: i,
    content_sha256: String(i).repeat(64),
    status: "ready",
    expires_at: at(500),
    visual_submitted: false,
    byte_size: 50000,
    actual_duration_seconds: i ? 20 : 180,
    requested_start_at: boundary[i]!,
    requested_end_at: boundary[i + 1]!,
  }));
  const m = multipartManifest(rows)!;
  const samples = await Promise.all(
    [5, 35, 65, 95, 125, 155, 185, 197].map(async (n) => ({
      partIndex: Number(n >= 180),
      offsetMs: n * 1000,
      jpeg: (
        await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: n, g: 60, b: 80 } } })
          .jpeg()
          .toBuffer()
      ).toString("base64"),
    })),
  );
  const s = {
    org,
    camera,
    agent,
    enabled: true,
    scopes: [{ branchId: "1", terminalId: "ABCDEF123456", zoneIds: [zone] }],
    zones: new Map([[zone, { polygon: [], zoneHash: fiscal.revision, profileId: zone }]]),
  };
  const input = {
    anchorId: m.anchorId,
    leaseId: crypto.randomUUID(),
    manifestSha256: m.manifestSha256,
    zoneSha256: fiscal.revision,
  };
  let status = "claimed",
    overdue = false,
    providerCalls: number | null = null;
  let mode = "route",
    scoped = true,
    failSave = false,
    changed = false;
  const avoided: number[] = [];
  const db = {
    rpc: () => ({ abortSignal: async () => ({ data: scoped ? { ...permit, mode } : null }) }),
    from: (table: string) => ({
      eq() {
        return this;
      },
      is() {
        return this;
      },
      gt() {
        return this;
      },
      select() {
        return this;
      },
      order() {
        return this;
      },
      abortSignal() {
        return this;
      },
      update(patch: {
        comparison?: { lunaAvoided: number };
        status?: string;
        review_report?: { providerCalls: number };
      }) {
        if (patch.comparison) avoided.push(patch.comparison.lunaAvoided);
        if (patch.status) status = patch.status;
        if (patch.review_report) providerCalls = patch.review_report.providerCalls;
        return this;
      },
      limit: async () => ({
        data:
          table === "pdv_sale_clips"
            ? rows
            : [
                {
                  line_position: 1,
                  product_name: changed && status === "reviewing" ? "changed" : "private-item",
                  quantity: 3,
                  is_cancelled: false,
                },
              ],
      }),
      maybeSingle: async () => ({
        data:
          table === "pdv_v4_multipart_results" && failSave && status === "completed"
            ? null
            : table === "pdv_sale_clips"
              ? rows[0]
              : table === "pdv_legal_sale_records"
                ? { registered_units: 3, cancelled_units: 0, has_payment_record: true, is_reversed: false }
                : table === "pdv_decision_runs"
                  ? permit
                  : {
                      status,
                      zone_id: zone,
                      qwen_report: overdue ? { routing: "luna_after_30_minutes" } : { count: 1, allPartsSampled: true },
                    },
      }),
    }),
  } as unknown as SupabaseClient;
  let clear = true;
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const body = String(options.body);
    if (String(url).endsWith("/decisions")) {
      calls.push("decisions");
      assert.doesNotMatch(body, /private-item|registeredUnits/);
      return Response.json(reply(body, clear ? { last: "8" } : { visibility: "occlusion" }));
    }
    calls.push(body.includes("registeredUnits") ? "context" : "independent");
    return new Response(null, { status: 429 });
  });
  await runMultipartV4(db, s, {
    ...input,
    action: "multipart-complete",
    qwen: {
      count: 3,
      samples: samples.map(({ partIndex, offsetMs }) => ({ partIndex, offsetMs })).filter((_, i) => i % 2 === 0),
      limited: false,
      elapsedSeconds: 2,
    },
  });
  assert.equal(status, "completed");
  assert.deepEqual(calls, []);
  const review = async () => {
    status = "review_pending";
    calls.length = 0;
    return runMultipartV4(db, s, { ...input, action: "multipart-review", frames: samples });
  };
  assert.deepEqual((await review()).body, { ok: true, status: "completed", final: "compatible" });
  assert.deepEqual(calls, ["decisions"]);
  assert.equal(providerCalls, 0);
  assert.deepEqual(avoided, [1]);
  failSave = true;
  assert.notEqual((await review()).status, 200);
  assert.equal(avoided.at(-1), 0);
  failSave = false;
  changed = true;
  assert.equal((await review()).body.ok, true);
  assert.equal(avoided.at(-1), 0);
  changed = false;
  mode = "compare";
  await review();
  assert.deepEqual(calls, ["decisions", "independent", "context"]);
  assert.equal(avoided.at(-1), 0);
  scoped = false;
  await review();
  assert.deepEqual(calls, ["independent", "context"]);
  scoped = true;
  mode = "route";
  clear = false;
  await review();
  assert.deepEqual(calls, ["decisions", "independent", "context"]);
  assert.equal(providerCalls, 2);
  overdue = true;
  clear = true;
  await review();
  assert.deepEqual(calls, ["independent", "decisions"]);
  assert.equal(providerCalls, 1);
  process.env.PDV_DECISIONS_ENABLED = "false";
  await review();
  assert.deepEqual(calls, ["independent", "context"]);
});

test("V4 retains the original Qwen permit check and skips the paid review only on an accepted decision", () => {
  const route = readFileSync("app/api/pdv/local-inference/route.ts", "utf8");
  assert.match(
    route,
    /matchesPaidFiscalCount\(fiscal\?\.fiscal,local\.candidateCount\)\)return reply\(\{ok:true,permitId:null\}/,
  );
  assert.match(route, /const firstRequest=trial\?\.accepted\?Promise\.resolve\(null\):analyzePdvTemporalSequence/);
  assert.match(route, /const contextualRequired=!confirmed&&requiresContextualReview/);
  assert.doesNotMatch(route, /const resolved=matchesPaidFiscalCount/);
});
