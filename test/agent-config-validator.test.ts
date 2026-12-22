import { test } from "node:test";
import assert from "node:assert/strict";
import { conditionalConfigHeaders } from "../src/lib/agent-config-validator";
import { fetchAgentConfig, type ConfigValidator } from "../agent/src/api";

test("config validator is session scoped and never substitutes for authorization or actions", async () => {
  const original = globalThis.fetch;
  const cache: ConfigValidator = {};
  const url = "https://monitoria.cam";
  const payload = { ok:true, agent:{id:"a",name:"test"}, cameras:[{id:"one", monitoringAllowed:true}] };
  const time = "2026-12-22T12:00:00Z";
  const next = "2026-12-22T12:00:20Z";
  const h = conditionalConfigHeaders(payload,time);
  assert.notEqual(h.ETag, conditionalConfigHeaders({...payload,cameras:[]},time).ETag);
  const seen:(string|null)[] = [];
  const queue = [
    Response.json({...payload,serverTime:time},{headers:h}),
    new Response(null,{status:304,headers:conditionalConfigHeaders(payload,next)}),
    Response.json({...payload,serverTime:time},{headers:h}),
    new Response(null,{status:401}),
    Response.json({...payload,discovery:{id:"cmd"},serverTime:next},{headers:h}),
    new Response(null,{status:304,headers:h}),
  ];
  globalThis.fetch = async (_,init) => {
    seen.push(new Headers(init?.headers).get("if-none-match"));
    return queue.shift()!;
  };
  try {
    const initial = await fetchAgentConfig(url,"a",cache);
    initial.cameras.length = 0;
    const validated = await fetchAgentConfig(url,"a",cache);
    assert.equal(validated.serverTime,next);
    assert.equal(validated.cameras.length,1);
    await fetchAgentConfig(url,"b",cache);
    await assert.rejects(fetchAgentConfig(url,"b",cache),/401/);
    assert.equal(cache.current,undefined);
    await fetchAgentConfig(url,"b",cache);
    assert.equal(cache.current,undefined);
    await assert.rejects(fetchAgentConfig(url,"b",cache),/sem validação/);
    assert.deepEqual(seen,[null,h.ETag,null,h.ETag,null,null]);
  } finally { globalThis.fetch = original; }
});
