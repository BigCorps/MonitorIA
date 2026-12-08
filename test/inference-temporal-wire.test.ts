import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { hybridPublishSchema } from "../src/vision/inference-hybrid";
import { interpretPilot } from "../src/vision/inference-pilot-interpreter.mjs";
import { validTemporal } from "../src/vision/inference-temporal";

for (const [fixture,expected] of [["temporal-wire","sentido de entrada"],["temporal-clothing","roupa azul"]] as const) {
  const data=JSON.parse(readFileSync(new URL("./fixtures/inference-hybrid/"+fixture+".json",import.meta.url),"utf8"));
  test(fixture+" preserves legacy wire and presents supported local facts",()=>{
    assert.equal(hybridPublishSchema.parse(data.legacy).view.temporal,undefined);
    const packet=hybridPublishSchema.parse(data.temporal);
    const view=packet.view;
    const extra=view.temporal!;
    const from=Date.parse(view.context.firstAt),to=Date.parse(view.context.lastAt);
    const valid=(candidate=extra, request="agent-"+packet.ingestionId, gaps=false, frames=view.selectedFrames!)=>
      validTemporal(candidate,view.context.facts,request,from,to,gaps,frames);
    assert.ok(valid());
    assert.equal(valid(extra,"agent-00000000-0000-0000-0000-000000000000"),false);
    assert.equal(valid(extra,undefined,true),false);
    assert.equal(valid(extra,undefined,false,1),false);
    const broken=structuredClone(extra);
    const evidence=(broken.observations[0]?.evidence ?? broken.appearance[0].clothing[0].evidence);
    evidence[1].sha256=evidence[0].sha256;
    assert.equal(valid(broken),false);
    const result=interpretPilot({test_status:view.status, facts:view.context.facts.map(fact=>({
      ...fact,ruleCode:fact.ruleCode??undefined,observedClass:fact.observedClass??undefined,
    })), temporal:extra});
    assert.match(result.summary,new RegExp(expected));
    assert.equal(result.requiresReview,true);
  });
}

test("projection grants service access only to the exact pilot scope",async()=>{
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA inference_hybrid;
      CREATE TABLE inference_hybrid.homolog_scope (organization_id uuid,agent_id uuid,camera_ids uuid[]);
      CREATE TABLE inference_hybrid.revisions (ingestion_id uuid, revision integer, engine text, body jsonb);
      CREATE TABLE public.event_ingestions (id uuid, organization_id uuid, source_agent_id uuid, camera_id uuid);
      GRANT USAGE ON SCHEMA inference_hybrid TO service_role;
      GRANT SELECT ON ALL TABLES IN SCHEMA inference_hybrid TO service_role;
      GRANT SELECT ON public.event_ingestions TO service_role;
    `);
    await db.exec(readFileSync(new URL("../docs/operations/monitoria-2/lab/inference-temporal-projection.sql",import.meta.url),"utf8"));
    const ids=Array.from({length:6},(_,index)=>"11111111-1111-4111-8111-11111111111"+index);
    const [org,agent,camera,allowed,blocked,other]=ids;
    await db.query("INSERT INTO inference_hybrid.homolog_scope VALUES($1,$2,ARRAY[$3::uuid])",[org,agent,camera]);
    await db.query("INSERT INTO public.event_ingestions VALUES($1,$2,$3,$4),($5,$6,$3,$4)",[allowed,org,agent,camera,blocked,other]);
    const body={evidenceMode:"shared_capture",temporal:{schemaVersion:"monitoria-hybrid-temporal/1"}};
    await db.query("INSERT INTO inference_hybrid.revisions VALUES($1,1,'inference',$3),($2,1,'inference',$3)",[allowed,blocked,body]);
    await db.exec("SET ROLE authenticated");
    await assert.rejects(db.query("SELECT public.inference_homolog_temporal_read($1::uuid[])",[[allowed]]),/permission denied/);
    await db.exec("RESET ROLE; SET ROLE service_role");
    const result=await db.query<{data:Record<string,unknown>}>("SELECT public.inference_homolog_temporal_read($1::uuid[]) AS data",[[allowed,blocked]]);
    assert.deepEqual(Object.keys(result.rows[0].data),[allowed]);
  } finally { await db.close(); }
});
