import test from "node:test";
import assert from "node:assert/strict";
import {makeVisualQueue} from "../src/pdv-legal/visual-queue";
const org="00000000-0000-4000-8000-000000000001",job="00000000-0000-4000-8000-000000000002",token="00000000-0000-4000-8000-000000000003";
test("fila envia escopo fixo, valida resultado e não expõe erro do banco",async()=>{
 const calls:{name:string;args:Record<string,unknown>}[]=[];
 const q=makeVisualQueue(async(name,args)=>{calls.push({name,args});return {data:name.endsWith("claim")?[{job_id:job,token,session_id:job,camera_id:job,input_digest:"a".repeat(64),deadline:"2026-10-27T12:00:00Z"}]:true,error:null};},org);
 assert.equal((await q.claim())?.jobId,job);assert.equal(await q.finish(job,token,"video_gap"),true);
 assert.ok(calls.every(c=>c.args.p_org===org));
 const bad=makeVisualQueue(async()=>({data:null,error:"secret"}),org);
 await assert.rejects(()=>bad.claim(),/pdv_visual_queue_unavailable/);
});
test("resposta malformada e escopo inválido são recusados",async()=>{
 assert.throws(()=>makeVisualQueue(async()=>({data:[],error:null}),"wrong"),/scope_invalid/);
 const q=makeVisualQueue(async()=>({data:[{job_id:job}],error:null}),org);
 await assert.rejects(()=>q.claim(),/response_invalid/);
});
