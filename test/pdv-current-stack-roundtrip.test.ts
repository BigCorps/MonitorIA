import { readLegacyPdvSql } from "./support/pdv-legacy-sql";
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
import sharp from "sharp";
import type OpenAI from "openai";
import type {SupabaseClient} from "@supabase/supabase-js";
import {parseTemporalSubmission,admitTemporalSubmission,storeTemporalSubmission} from "../src/pdv-legal/temporal-ingestion";
import {makeTemporalStorage} from "../src/pdv-legal/temporal-storage";
import {processPdvTemporalSession} from "../src/pdv-legal/temporal-session-executor";
import {analyzePdvTemporalSequence,estimatePdvOpenAiCostUsd} from "../src/vision/pdv-temporal-provider";
import {parseTemporalZone,maskTemporalZoneImage} from "../src/pdv-legal/temporal-zone";
import {aggregateTemporalMetrics} from "../src/pdv-legal/temporal-metrics";

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
test("SYNTHETIC current-stack roundtrip persists immutable JPEGs, one grouped analysis and actual reported accounting",async()=>{
 const db=new PGlite();
 try{
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);create table storage.objects(bucket_id text);alter table storage.objects enable row level security;create table organizations(id uuid primary key);create table cameras(id uuid primary key,organization_id uuid);create table pdv_legal_camera_bindings(organization_id uuid,camera_id uuid,zone_id uuid,branch_code text,terminal_id text,status text);`);
  await db.exec(readLegacyPdvSql("20261028134816_pdv_temporal_sessions_off.sql"));
  await db.exec(readFileSync("supabase/migrations/20261111174500_pdv_temporal_openai_usage.sql","utf8"));
  await db.query("insert into organizations values($1)",[id(1)]);
  await db.query("insert into cameras values($1,$2)",[id(2),id(1)]);
  await db.query("insert into pdv_legal_camera_bindings values($1,$2,$3,'37766','8CFE728B0857','draft')",[id(1),id(2),id(4)]);
  await db.query("insert into pdv_temporal_gates values($1,true)",[id(1)]);
  const rpc=async(name:string,args:Record<string,unknown>)=>{
   const entries=Object.entries(args),parameters=entries.map(([,v])=>typeof v==="object"&&v!==null?JSON.stringify(v):v);
   const call=`${name}(${entries.map(([k],i)=>`${k}=>$${i+1}`).join(",")})`;
   try{const r=await db.query<{data:unknown}>(name==="pdv_temporal_claim"?`select * from ${call}`:`select ${call} data`,parameters);
    return {data:name==="pdv_temporal_claim"?JSON.parse(JSON.stringify(r.rows)):r.rows[0]!.data,error:null};
   }catch(error){return {data:null,error};}
  };
  const storage=makeTemporalStorage(rpc,id(1));
  const jpeg=await sharp({create:{width:32,height:32,channels:3,background:"white"}}).jpeg().toBuffer();
  const sequence={version:1,organizationId:id(1),cameraId:id(2),sessionId:id(3),zoneId:id(4),branchId:"37766",terminalId:"8CFE728B0857",startedAt:"2026-10-28T12:00:00Z",endedAt:"2026-10-28T12:00:01Z",clock:{status:"measured",offsetSeconds:0,uncertaintyMs:1},coverage:{sessionComplete:false,maximumGapMs:1000},frames:[{evidenceId:id(5),sequence:0,offsetMs:0},{evidenceId:id(6),sequence:1,offsetMs:1000}]};
  const submission=parseTemporalSubmission({sequence,images:sequence.frames.map(f=>({evidenceId:f.evidenceId,imageBase64:jpeg.toString("base64"),byteSize:jpeg.length}))},id(1),id(2));
  assert.equal(submission.sequence.clock.status,"unverified");
  const objects=new Map<string,Buffer>();let writes=0;
  const bucket={upload:async(path:string,bytes:Buffer)=>{if(objects.has(path))return {error:{code:"exists"}};writes++;objects.set(path,Buffer.from(bytes));return {error:null};},download:async(path:string)=>({error:null,data:new Blob([new Uint8Array(objects.get(path)!)])})};
  const admin={storage:{from:(name:string)=>{assert.equal(name,"pdv-temporal-frames");return bucket;}}} as unknown as SupabaseClient;
  const admit=()=>admitTemporalSubmission(submission,(s,n,f)=>storage.reserveUpload(s,n,f),()=>storeTemporalSubmission(admin,submission,(s,f)=>storage.registerSequence(s,f)));
  assert.equal((await admit()).status,"registered");assert.equal((await admit()).status,"registered");assert.equal(writes,2);
  const zone=parseTemporalZone(id(7),id(4),[{x:0,y:0},{x:.5,y:0},{x:.5,y:1},{x:0,y:1}]);
  let calls=0;
  const client={chat:{completions:{create:async(body:any)=>{calls++;assert.equal(body.messages[1].content.filter((c:any)=>c.type==="image_url").length,2);return {id:"synthetic-provider",usage:{prompt_tokens:20,completion_tokens:5,estimated_cost:.001},choices:[{finish_reason:"stop",message:{content:JSON.stringify({version:1,sessionActivity:"uncertain",tracks:[],uncertainties:["insufficient_sequence"]})}}]};}}}} as unknown as OpenAI;
  const deps={enabled:true,authorize:async()=>true,zoneContext:zone.context,storage,resolveFrames:async()=>Promise.all(submission.images.map(async i=>({evidenceId:i.evidenceId,dataUrl:`data:image/png;base64,${(await maskTemporalZoneImage(objects.get(i.storagePath)!,zone)).toString("base64")}`}))),analyze:(s:unknown,images:readonly {evidenceId:string;dataUrl:string}[],options:any)=>analyzePdvTemporalSequence(s,images,{...options,client})};
  const outcomes=await Promise.all([processPdvTemporalSession(submission.sequence,deps),processPdvTemporalSession(submission.sequence,deps)]);
  assert.equal(outcomes.filter(o=>o.status==="stored").length,1);assert.equal(calls,1);
  assert.equal((await processPdvTemporalSession(submission.sequence,deps)).status,"reused");assert.equal(calls,1);
  const rows=await db.query<{state:string;attempts:number;usage_unknown:boolean;visual:unknown}>("select state,attempts,usage_unknown,visual from pdv_temporal_sessions");
  const metrics=aggregateTemporalMetrics(rows.rows);assert.equal(metrics.reportedCostUsd,estimatePdvOpenAiCostUsd(20,0,5));assert.equal(metrics.reportedInputTokens,20);assert.equal(metrics.durableAttempts,1);
  // Gate revocation blocks replay before any further storage writes or paid calls.
  await db.query("update pdv_temporal_gates set enabled=false");assert.equal((await admit()).status,"limited");assert.equal(writes,2);assert.equal(calls,1);
 }finally{await db.close();}
});
