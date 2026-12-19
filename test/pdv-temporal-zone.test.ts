import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import {parseTemporalZone,maskTemporalZoneImage,sameTemporalZone,resolveTemporalZone,combineTemporalZones} from "../src/pdv-legal/temporal-zone";
import {processPdvTemporalSession,temporalVisualDigest,type StoredTemporalVisual,type TemporalSessionDependencies} from "../src/pdv-legal/temporal-session-executor";
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const square=[{x:.25,y:.25},{x:.75,y:.25},{x:.75,y:.75},{x:.25,y:.75}];
const zone=parseTemporalZone(id(1),id(2),square);
const sequence={version:1 as const,organizationId:id(3),cameraId:id(4),sessionId:id(5),zoneId:id(2),branchId:"37766",terminalId:"8CFE728B0857",startedAt:"2030-01-01T12:00:00Z",endedAt:"2030-01-01T12:00:01Z",clock:{status:"unverified" as const,offsetSeconds:0,uncertaintyMs:null},coverage:{sessionComplete:false,maximumGapMs:1000},frames:[{evidenceId:id(6),sequence:0,offsetMs:0},{evidenceId:id(7),sequence:1,offsetMs:1000}]};
test("authorized polygon preserves inside pixels and makes all outside pixels exactly black",async()=>{
 const original=await sharp({create:{width:32,height:24,channels:3,background:{r:220,g:40,b:70}}}).jpeg().toBuffer();
 const masked=await maskTemporalZoneImage(original,zone);
 const {data,info}=await sharp(masked).raw().toBuffer({resolveWithObject:true});
 assert.equal(info.width,32);assert.equal(info.height,24);assert.ok(masked.length<=262144);
 for(let y=0;y<24;y++)for(let x=0;x<32;x++){
  const pixel=[...data.subarray((y*32+x)*3,(y*32+x+1)*3)];
  if(x>=8&&x<24&&y>=6&&y<18)assert.ok(pixel[0]!>200);else assert.deepEqual(pixel,[0,0,0]);
 }
});
test("degenerate, crossing, foreign context and aborted masks fail closed",async()=>{
 assert.throws(()=>parseTemporalZone(id(1),id(2),[{x:0,y:0},{x:1,y:0},{x:.5,y:0}]));
 assert.throws(()=>parseTemporalZone(id(1),id(2),[{x:0,y:0},{x:1,y:1},{x:0,y:1},{x:1,y:0}]));
 assert.throws(()=>parseTemporalZone(id(1),id(2),[{x:-1,y:0},{x:1,y:0},{x:0,y:1}]));
 const original=await sharp({create:{width:16,height:16,channels:3,background:"red"}}).jpeg().toBuffer();
 await assert.rejects(maskTemporalZoneImage(original,{...zone,context:{...zone.context,polygonHash:"a".repeat(64)}}));
 await assert.rejects(maskTemporalZoneImage(original,zone,AbortSignal.abort()));
 assert.equal(sameTemporalZone(zone.context,parseTemporalZone(id(8),id(2),square).context),false);
 assert.equal(sameTemporalZone(zone.context,parseTemporalZone(id(1),id(2),[{x:0,y:0},{x:1,y:0},{x:1,y:1}]).context),false);
});
test("zone resolver is tenant/camera/active-profile scoped and rejects malformed database polygon",async()=>{
 const reads:{table:string;filters:Record<string,unknown>}[]=[];
 const admin={from(table:string){const filters:Record<string,unknown>={};reads.push({table,filters});const query={select(){return query;},eq(k:string,v:unknown){filters[k]=v;return query;},abortSignal(){return query;},async maybeSingle(){return {error:null,data:table==="camera_zones"?{camera_profile_id:id(1),polygon:[{x:2,y:0},{x:1,y:0},{x:1,y:1}]}:{id:id(1)}};}};return query;}};
 assert.equal(await resolveTemporalZone(admin as never,sequence),null);
 assert.equal(reads[0]!.filters.organization_id,sequence.organizationId);assert.equal(reads[0]!.filters.id,sequence.zoneId);
 assert.equal(reads[1]!.filters.camera_id,sequence.cameraId);assert.equal(reads[1]!.filters.organization_id,sequence.organizationId);assert.equal(reads[1]!.filters.is_active,true);
});
test("changed or missing zone proof cannot reuse stored observations or call provider",async()=>{
 let calls=0;
 const visual:StoredTemporalVisual={version:1,digest:temporalVisualDigest(sequence),sequence,zoneContext:zone.context,analysis:{status:"inconclusive",result:null,reason:"timeout",usage:{status:"unknown",provider:"deepinfra",model:"test",responseId:null,inputTokens:null,cachedInputTokens:null,outputTokens:null,latencyMs:1,providerCalls:1,estimatedCostUsd:null}}};
 const deps:TemporalSessionDependencies={enabled:true,zoneContext:parseTemporalZone(id(8),id(2),square).context,authorize:async()=>true,storage:{loadVisual:async()=>visual,claim:async()=>null,commitVisual:async()=>false,recordFailure:async()=>{}},resolveFrames:async()=>[],analyze:async()=>{calls++;return visual.analysis;}};
 assert.equal((await processPdvTemporalSession(sequence,deps)).status,"unavailable");assert.equal(calls,0);
 assert.equal((await processPdvTemporalSession(sequence,{...deps,zoneContext:zone.context})).status,"reused");
 assert.equal((await processPdvTemporalSession(sequence,{...deps,storage:{...deps.storage,loadVisual:async()=>({...visual,zoneContext:undefined})}})).status,"unavailable");
});
test("invalid masking input stops the executor before any provider invocation",async()=>{
 let calls=0;
 const now=Date.now();
 const deps:TemporalSessionDependencies={enabled:true,zoneContext:zone.context,authorize:async()=>true,
  storage:{loadVisual:async()=>null,claim:async()=>({token:id(9),deadline:new Date(now+60000).toISOString()}),commitVisual:async()=>false,recordFailure:async()=>{}},
  resolveFrames:async()=>{await maskTemporalZoneImage(Buffer.alloc(16),{...zone,polygon:[{x:0,y:0},{x:1,y:0},{x:.5,y:0}]});return [];},
  analyze:async()=>{calls++;throw new Error("must not call");}};
 assert.equal((await processPdvTemporalSession(sequence,deps)).status,"unavailable");assert.equal(calls,0);
});

test("shared mask preserves only the two surfaces; the divider stays black",async()=>{
 const left=parseTemporalZone(id(1),id(2),[{x:.125,y:.25},{x:.375,y:.25},{x:.375,y:.75},{x:.125,y:.75}]);
 const right=parseTemporalZone(id(1),id(9),[{x:.625,y:.25},{x:.875,y:.25},{x:.875,y:.75},{x:.625,y:.75}]);
 const combined=combineTemporalZones(left,right);
 assert.equal(combined.context.zoneId,left.context.zoneId);
 assert.equal(sameTemporalZone(combined.context,left.context),false);
 const image=await sharp({create:{width:32,height:24,channels:3,background:"red"}}).jpeg().toBuffer();
 const {data}=await sharp(await maskTemporalZoneImage(image,combined)).raw().toBuffer({resolveWithObject:true});
 for(let y=0;y<24;y++)for(let x=0;x<32;x++){
  const pixel=[...data.subarray((y*32+x)*3,(y*32+x+1)*3)];
  if(y>=6&&y<18&&((x>=4&&x<12)||(x>=20&&x<28)))assert.ok(pixel[0]!>200);
  else assert.deepEqual(pixel,[0,0,0]);
 }
 await assert.rejects(maskTemporalZoneImage(image,{...combined,additionalPolygons:[]}));
 assert.throws(()=>combineTemporalZones(left,parseTemporalZone(id(8),id(9),square)));
});

test("local counter crop magnifies the authorized region without leaking outside pixels",async()=>{
 const image=await sharp({create:{width:80,height:60,channels:3,background:"red"}}).jpeg().toBuffer();
 const triangular=parseTemporalZone(id(1),id(2),[{x:.25,y:.25},{x:.75,y:.25},{x:.25,y:.75}]);
 const original=await sharp(await maskTemporalZoneImage(image,triangular)).raw().toBuffer({resolveWithObject:true});
 const cropped=await sharp(await maskTemporalZoneImage(image,triangular,undefined,262144,true)).raw().toBuffer({resolveWithObject:true});
 assert.equal(cropped.info.width,40);assert.equal(cropped.info.height,30);
 for(let y=0;y<30;y++)for(let x=0;x<40;x++){
  const a=(y*40+x)*3,b=((y+15)*80+x+20)*3;
  assert.deepEqual(cropped.data.subarray(a,a+3),original.data.subarray(b,b+3));
 }
 assert.deepEqual([...cropped.data.subarray(-3)],[0,0,0]);
 assert.ok(cropped.data[0]!>200);
});

test("native focused checkout preserves fine source pixels and exact mask before integer zoom",async()=>{
 const width=1600,height=1000;
 const raw=Buffer.alloc(width*height*3);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const p=(y*width+x)*3;
  // Outside the checkout bounding box: a distinctive foreign color.
  if(x<400||x>=560||y<250||y>=450){raw[p+1]=255;continue;}
  raw[p]=(x+y)%2===0?255:0;raw[p+2]=(x+y)%2===0?0:255;
 }
 const input=await sharp(raw,{raw:{width,height,channels:3}}).png().toBuffer();
 const triangle=parseTemporalZone(id(1),id(2),[{x:.25,y:.25},{x:.35,y:.25},{x:.25,y:.45}]);
 const focused=await maskTemporalZoneImage(input,triangle,undefined,96*1024,true,true);
 const image=await sharp(focused).raw().toBuffer({resolveWithObject:true});
 assert.equal(image.info.width,480);assert.equal(image.info.height,600);
 assert.ok(focused.length<=96*1024);
 // Distinct adjacent native pixels survive; no artificial detail generation.
 assert.deepEqual([...image.data.subarray(0,3)],[255,0,0]);
 assert.deepEqual([...image.data.subarray(9,12)],[0,0,255]);
 assert.deepEqual([...image.data.subarray(-3)],[0,0,0]);
 for(let i=1;i<image.data.length;i+=3)assert.equal(image.data[i],0);
 await assert.rejects(maskTemporalZoneImage(input,{...triangle,context:{...triangle.context,polygonHash:"f".repeat(64)}},undefined,96*1024,true,true));
 await assert.rejects(maskTemporalZoneImage(input,triangle,AbortSignal.abort(),96*1024,true,true));
});

test("local clip resolver uses the frozen physical polygon, not the newly active profile",async()=>{
 const local={...sequence,version:2 as const,terminalId:"1",branchId:"1",
  localReceipt:{provider:"syndata" as const,moduleId:id(20),saleId:"42"}};
 const changed=[{x:.1,y:.1},{x:.6,y:.1},{x:.6,y:.6},{x:.1,y:.6}];
 const proof=parseTemporalZone(id(21),local.zoneId,changed);
 const reads:{table:string;filters:Record<string,unknown>}[]=[];
 const admin={from(table:string){
  const filters:Record<string,unknown>={};reads.push({table,filters});
  const q={select(){return q;},eq(k:string,v:unknown){filters[k]=v;return q;},abortSignal(){return q;},async maybeSingle(){
   if(table==="pdv_sale_clips")return {error:null,data:{analysis_zone_id:id(22),status:"ready",
    expires_at:new Date(Date.now()+60000).toISOString(),requested_start_at:local.startedAt,requested_end_at:local.endedAt}};
   if(table==="camera_zones")return {error:null,data:{camera_profile_id:id(21),polygon:changed}};
   return {error:null,data:{id:id(21)}};
  }};return q;
 }};
 const restored=await resolveTemporalZone(admin as never,local,{expectedContext:proof.context});
 assert.ok(restored);assert.deepEqual(restored.context,proof.context);
 assert.equal(reads[0]!.filters.local_module_id,id(20));assert.equal(reads[0]!.filters.sale_id,"42");
 assert.equal(reads[0]!.filters.organization_id,local.organizationId);assert.equal(reads[0]!.filters.camera_id,local.cameraId);
 assert.equal(reads[0]!.filters.zone_id,local.zoneId);
 assert.equal(reads[1]!.filters.id,id(22));assert.equal(reads[2]!.filters.is_active,undefined);
 assert.equal(await resolveTemporalZone(admin as never,local,{expectedContext:zone.context}),null);
});

test("profile continuity draft preserves old clip snapshots and fails ambiguous activation atomically",async()=>{
 const {PGlite}=await import("@electric-sql/pglite");
 const {readFileSync}=await import("node:fs");
 const db=new PGlite();
 const org=id(30),camera=id(31),module=id(32),agent=id(33),oldProfile=id(34),nextProfile=id(35),badProfile=id(36),oldZone=id(37),nextZone=id(38),badZone=id(39),otherBadZone=id(40);
 const polygon=JSON.stringify(square),different=JSON.stringify([{x:.1,y:.1},{x:.8,y:.1},{x:.8,y:.8},{x:.1,y:.8}]);
 try{
  await db.exec(`
   create role anon;create role authenticated;create role service_role;
   create table public.camera_profiles(id uuid primary key,organization_id uuid,camera_id uuid,is_active boolean,version integer);
   create table public.camera_zones(id uuid primary key,organization_id uuid,camera_profile_id uuid references public.camera_profiles(id),zone_type text,name text,polygon jsonb);
   create table public.agent_pdv_modules(id uuid primary key,organization_id uuid,agent_id uuid,branch_code text,enabled boolean,paused boolean);
   create table public.agent_pdv_terminals(module_id uuid,camera_id uuid,terminal_id text,zone_id uuid);
   create table public.pdv_legal_camera_bindings(organization_id uuid,camera_id uuid,zone_id uuid,status text);
   create table public.pdv_sale_clips(id uuid primary key,local_module_id uuid,organization_id uuid,agent_id uuid,camera_id uuid,branch_code text,terminal_id text,sale_id text,zone_id uuid);
   create function public.activate_camera_profile(p_organization_id uuid,p_profile_id uuid,p_reviewed_by uuid)
   returns table(camera_id uuid,active_profile_id uuid,active_version integer) language plpgsql as $$
   declare target public.camera_profiles%rowtype;
   begin
    select * into target from public.camera_profiles p where p.id=p_profile_id and p.organization_id=p_organization_id;
    if not found then raise exception 'profile_not_found';end if;
    update public.camera_profiles p set is_active=(p.id=target.id) where p.camera_id=target.camera_id and p.organization_id=p_organization_id;
    return query select target.camera_id,target.id,target.version;
   end $$;
   insert into public.camera_profiles values ('${oldProfile}','${org}','${camera}',true,1),('${nextProfile}','${org}','${camera}',false,2),('${badProfile}','${org}','${camera}',false,3);
   insert into public.camera_zones values ('${oldZone}','${org}','${oldProfile}','service','Caixa 1','${polygon}'),('${nextZone}','${org}','${nextProfile}','service','Caixa 1','${different}'),('${badZone}','${org}','${badProfile}','service','Caixa 1','${polygon}'),('${otherBadZone}','${org}','${badProfile}','service','Caixa 1','${different}');
   insert into public.agent_pdv_modules values ('${module}','${org}','${agent}','1',true,false);
   insert into public.agent_pdv_terminals values ('${module}','${camera}','1','${oldZone}');
   insert into public.pdv_sale_clips values ('${id(41)}','${module}','${org}','${agent}','${camera}','1','1','old','${oldZone}');
  `);
  await db.exec(readFileSync("docs/operations/pdv-profile-continuity-migration.sql","utf8"));
  const active=async()=> (await db.query<{id:string}>("select id from public.camera_profiles where camera_id=$1 and is_active",[camera])).rows.map(r=>r.id);
  const activate=async(profile:string,versioned:boolean)=>db.query("select * from public."+(versioned?"activate_camera_profile_with_pdv_versions":"activate_camera_profile")+"($1,$2,$3)",[org,profile,agent]);
  await assert.rejects(activate(nextProfile,false),/pdv_profile_versioned_activation_required/);
  assert.deepEqual(await active(),[oldProfile]);
  await activate(nextProfile,true);assert.deepEqual(await active(),[nextProfile]);
  const insert=async(clip:string,sale:string)=>db.query("insert into public.pdv_sale_clips(id,local_module_id,organization_id,agent_id,camera_id,branch_code,terminal_id,sale_id,zone_id) values ($1,$2,$3,$4,$5,'1','1',$6,$7)",[clip,module,org,agent,camera,sale,oldZone]);
  await insert(id(42),"old");await insert(id(43),"new");
  const rows=(await db.query<{sale_id:string;zone_id:string;analysis_zone_id:string}>("select sale_id,zone_id,analysis_zone_id from public.pdv_sale_clips order by id")).rows;
  assert.deepEqual(rows,[{sale_id:"old",zone_id:oldZone,analysis_zone_id:oldZone},{sale_id:"old",zone_id:oldZone,analysis_zone_id:oldZone},{sale_id:"new",zone_id:oldZone,analysis_zone_id:nextZone}]);
  await assert.rejects(activate(badProfile,true),/pdv_profile_zone_mapping_required/);
  assert.deepEqual(await active(),[nextProfile]);
  await assert.rejects(db.query("update public.pdv_sale_clips set analysis_zone_id=$1 where id=$2",[nextZone,id(41)]),/pdv_clip_zone_immutable/);
  await assert.rejects(db.query("update public.camera_zones set polygon=$1::jsonb where id=$2",[different,oldZone]),/pdv_frozen_zone_immutable/);
  assert.equal((await db.query<{ok:boolean}>("select has_function_privilege('anon','public.activate_camera_profile_with_pdv_versions(uuid,uuid,uuid)','execute') ok")).rows[0]?.ok,false);
 }finally{await db.close();}
});

test("ready local evidence admission requires exact reservation, stored video, opt-in and authorization",async()=>{
 const {PGlite}=await import("@electric-sql/pglite");
 const {readFileSync}=await import("node:fs");
 const db=new PGlite();
 const org=id(101),clip=id(102),camera=id(103),module=id(104),agent=id(105),zoneId=id(106),site=id(107),hash="a".repeat(64);
 const start="2026-12-09T12:00:00Z",end="2026-12-09T12:00:05Z";
 const frames=[id(108),id(109)].map(evidenceId=>({evidenceId,sha256:hash,storagePath:`${org}/${clip}/${evidenceId}/${hash}.jpg`,byteSize:100}));
 const seq={version:2,organizationId:org,sessionId:clip,cameraId:camera,zoneId,branchId:"1",terminalId:"2",localReceipt:{provider:"syndata",moduleId:module,saleId:"42"},startedAt:start,endedAt:end,clock:{status:"unverified",offsetSeconds:0,uncertaintyMs:null},coverage:{sessionComplete:false,maximumGapMs:5000},frames:frames.map((f,i)=>({evidenceId:f.evidenceId,sequence:i,offsetMs:i*1000}))};
 try{
 await db.exec(`
 create role anon;create role authenticated;create role service_role;
 create schema storage;create schema private;
 create table storage.objects(bucket_id text,name text,metadata jsonb);
 create table public.billing_accounts(organization_id uuid,metadata jsonb);
 create table public.camera_entitlements(organization_id uuid,camera_id uuid,monitoring_allowed boolean,clip_enabled boolean,plan_code text);
 create table public.cameras(id uuid,organization_id uuid,site_id uuid);
 create table public.agent_cameras(agent_id uuid,camera_id uuid,enabled boolean);
 create table public.agent_pdv_modules(id uuid,organization_id uuid,agent_id uuid,site_id uuid,provider text,enabled boolean,paused boolean,activated_at timestamptz,sales_visible_from timestamptz);
 create table public.agent_pdv_receipts(module_id uuid,sale_id text,terminal_id text,sale_received_at timestamptz);
 create table public.agent_pdv_terminals(module_id uuid,terminal_id text,camera_id uuid,zone_id uuid);
 create table public.pdv_legal_camera_bindings(camera_id uuid,organization_id uuid,status text,branch_code text,terminal_id text,zone_id uuid);
 create table public.pdv_sale_clips(id uuid,local_module_id uuid,sale_id text,terminal_id text,camera_id uuid,zone_id uuid,agent_id uuid,organization_id uuid,status text,lease_expires_at timestamptz,expires_at timestamptz,visual_submitted boolean,ready_at timestamptz,next_attempt_at timestamptz,content_sha256 text,byte_size bigint,branch_code text,requested_start_at timestamptz,requested_end_at timestamptz);
 create table public.pdv_temporal_gates(organization_id uuid,enabled boolean);
 create table public.pdv_temporal_upload_reservations(organization_id uuid,session_id uuid,digest text,frames jsonb,created_at timestamptz,byte_size bigint);
 create table public.pdv_temporal_sessions(organization_id uuid,session_id uuid,camera_id uuid,digest text,sequence jsonb,frames jsonb,state text default 'pending',lease_token uuid,leased_until timestamptz,updated_at timestamptz,expires_at timestamptz default now()+interval '1 day',unique(organization_id,session_id));
 insert into public.pdv_temporal_gates values('${org}',true);
 insert into public.cameras values('${camera}','${org}','${site}');
 insert into public.agent_cameras values('${agent}','${camera}',true);
 insert into public.agent_pdv_modules values('${module}','${org}','${agent}','${site}','syndata',true,false,now()-interval '1 day',null);
 insert into public.agent_pdv_receipts values('${module}','42','2','${end}');
 insert into public.agent_pdv_terminals values('${module}','2','${camera}','${zoneId}');
 insert into public.pdv_sale_clips values('${clip}','${module}','42','2','${camera}','${zoneId}','${agent}','${org}','ready',null,now()+interval '1 day',false,now()-interval '3 minutes',now()+interval '3 minutes','${hash}',500,'1','${start}','${end}');
 insert into public.billing_accounts values('${org}','{"pdvCountingProfile":{"mode":"continuous_passage_v1","enabled":true,"cameraId":"${camera}","moduleId":"${module}","effectiveFrom":"2026-12-09T00:00:00Z"}}');
 insert into public.camera_entitlements values('${org}','${camera}',true,true,'intensive');
 insert into public.pdv_temporal_upload_reservations values('${org}','${clip}','${hash}','${JSON.stringify(frames)}',now(),200);
 insert into storage.objects values('pdv-sale-clips','${org}/${camera}/${clip}.mp4','{"size":500}');
 `);
 await db.exec(readFileSync("docs/operations/pdv-ready-local-evidence-recovery.sql","utf8"));
 const scoped=readFileSync("supabase/migrations/20261219201520_pdv_module_scoped_analysis_policies.sql","utf8");
 const helper=scoped.slice(0,scoped.indexOf("-- Enumerate actual active"));
 const replacement=scoped.match(/CREATE OR REPLACE FUNCTION public\.pdv_temporal_register[\s\S]+?end \$function\$;/)?.[0];
 assert.ok(replacement);
 await db.exec(helper+replacement);
 const register=async(s:unknown=seq)=>(await db.query<{ok:boolean}>("select public.pdv_temporal_register($1,$2,$3,$4,$5::jsonb,$6::jsonb) ok",[org,clip,camera,hash,JSON.stringify(s),JSON.stringify(frames)])).rows[0]?.ok;
 assert.equal(await register(),false,"missing frame objects denied");
 for(const f of frames)await db.query("insert into storage.objects values ('pdv-temporal-frames',$1,$2::jsonb)",[f.storagePath,JSON.stringify({size:f.byteSize})]);
 await db.exec("update public.camera_entitlements set clip_enabled=false");assert.equal(await register(),false);await db.exec("update public.camera_entitlements set clip_enabled=true");
 await db.exec("update public.billing_accounts set metadata=jsonb_set(metadata,'{pdvCountingProfile,enabled}','false')");assert.equal(await register(),false);await db.exec("update public.billing_accounts set metadata=jsonb_set(metadata,'{pdvCountingProfile,enabled}','true')");
 const originalMetadata=(await db.query<{metadata:Record<string,unknown>}>("select metadata from public.billing_accounts")).rows[0]!.metadata;
 const setPolicy=async(entry:unknown)=>db.query("update public.billing_accounts set metadata=$1::jsonb",[JSON.stringify({...originalMetadata,pdvModuleProfiles:{[module]:entry}})]);
 await setPolicy({moduleId:module,cameraId:camera});assert.equal(await register(),false,"explicit profile must not inherit legacy grant");
 await setPolicy({moduleId:module,cameraId:id(999),pdvCountingProfile:originalMetadata.pdvCountingProfile});assert.equal(await register(),false,"foreign camera denied");
 await setPolicy({moduleId:module,cameraId:camera,pdvCountingProfile:originalMetadata.pdvCountingProfile});
 assert.equal(await register({...seq,terminalId:"1"}),false);
 assert.equal(await register({...seq,zoneId:id(110)}),false);
 assert.equal(await register({...seq,localReceipt:{...seq.localReceipt,saleId:"other"}}),false);
 assert.equal(await register(),true);
 assert.equal(await register(),true);
 assert.equal((await db.query<{n:number}>("select count(*)::int n from public.pdv_temporal_sessions")).rows[0]?.n,1);
 assert.equal((await db.query<{ok:boolean}>("select has_function_privilege('anon','public.pdv_temporal_register(uuid,uuid,uuid,text,jsonb,jsonb)','execute') ok")).rows[0]?.ok,false);
 }finally{await db.close();}
});


test("scoped display geometry corrects anamorphic footage after masking without changing ordinary frames",async()=>{
 const {pdvGeometryForScope,pdvDisplayAspect}=await import("../src/pdv-legal/media-geometry");
 const scope={cameraId:id(4),localReceipt:{moduleId:id(20)}};
 const metadata={pdvMediaGeometry:{version:1,enabled:true,cameraId:id(4),moduleId:id(20),sourceAspect:8/9,displayAspect:22/15}};
 const geometry=pdvGeometryForScope(metadata,scope);
 assert.ok(geometry);
 assert.equal(pdvGeometryForScope(metadata,{cameraId:id(99),localReceipt:scope.localReceipt}),undefined);
 assert.equal(pdvGeometryForScope(metadata,{cameraId:id(4),localReceipt:{moduleId:id(21)}}),undefined);
 assert.equal(pdvGeometryForScope(metadata,{cameraId:id(4)}),undefined);
 assert.equal(pdvDisplayAspect(geometry,960,1080),22/15);
 assert.equal(pdvDisplayAspect(geometry,568,640),22/15);
 assert.equal(pdvDisplayAspect(geometry,352,240),undefined);
 assert.equal(pdvDisplayAspect(geometry,1280,720),undefined);
 const input=await sharp({create:{width:160,height:180,channels:3,background:"red"}}).png().toBuffer();
 const triangle=parseTemporalZone(id(1),id(2),[{x:.25,y:.25},{x:.75,y:.25},{x:.25,y:.75}]);
 const corrected=await maskTemporalZoneImage(input,triangle,undefined,96*1024,true,true,geometry);
 const {data,info}=await sharp(corrected).raw().toBuffer({resolveWithObject:true});
 assert.equal(info.width,132);assert.equal(info.height,90);
 assert.ok(corrected.length<=96*1024);
 assert.deepEqual([...data.subarray(-3)],[0,0,0]);
 assert.ok(data[0]!>200);
 const legacy=await sharp({create:{width:352,height:240,channels:3,background:"red"}}).jpeg().toBuffer();
 assert.deepEqual(await maskTemporalZoneImage(legacy,triangle,undefined,96*1024,true,true,geometry),await maskTemporalZoneImage(legacy,triangle,undefined,96*1024,true,true));
});


test("attended context is scoped, dated and keeps peer checkout pixels masked",async()=>{
 const {selectAttendedBounds,attendedContextPolygon,normalizedAttention}=await import("../src/pdv-legal/attended-context");
 const {withAttendedContext}=await import("../src/pdv-legal/temporal-zone");
 const scope={profileId:id(1),cameraId:id(4),zoneId:id(2),terminalId:"2",startedAt:"2030-01-01T12:00:00Z",localReceipt:{moduleId:id(20)}};
 const bounds={left:.125,top:.125,right:.625,bottom:.875};
 const config={version:1,profileId:id(1),cameraId:id(4),moduleId:id(20),terminalId:"2",zoneId:id(2),effectiveFrom:"2030-01-01T11:00:00Z",bounds};
 const metadata={pdvAttendedContexts:[config]};
 assert.deepEqual(selectAttendedBounds(metadata,scope),bounds);
 assert.equal(selectAttendedBounds(metadata,{...scope,terminalId:"1"}),null);
 assert.equal(selectAttendedBounds(metadata,{...scope,localReceipt:{moduleId:id(21)}}),null);
 assert.equal(selectAttendedBounds(metadata,{...scope,startedAt:"2030-01-01T10:00:00Z"}),null);
 assert.equal(selectAttendedBounds({pdvAttendedContexts:[config,config]},scope),null);
 assert.equal(selectAttendedBounds(metadata,{...scope,localReceipt:undefined}),null);
 const primary=parseTemporalZone(id(1),id(2),[{x:.25,y:.25},{x:.5,y:.25},{x:.5,y:.75},{x:.25,y:.75}]);
 const peer=[{x:.75,y:.25},{x:.875,y:.25},{x:.875,y:.75},{x:.75,y:.75}];
 const polygon=attendedContextPolygon(bounds,primary.polygon,[peer]);
 assert.ok(polygon);
 assert.equal(attendedContextPolygon({...bounds,right:.8},primary.polygon,[peer]),null);
 assert.equal(attendedContextPolygon({...bounds,left:.3},primary.polygon,[peer]),null);
 assert.deepEqual(normalizedAttention(primary.polygon,polygon)[0],{x:.25,y:.1667});
 const expanded=withAttendedContext(primary,polygon);
 assert.equal(sameTemporalZone(expanded.context,primary.context),false);
 const original=await sharp({create:{width:32,height:32,channels:3,background:"red"}}).jpeg().toBuffer();
 const first=await sharp(await maskTemporalZoneImage(original,expanded,undefined,96*1024,false,false,undefined,true)).raw().toBuffer({resolveWithObject:true});
 const second=await maskTemporalZoneImage(original,expanded);
 assert.deepEqual(second,await maskTemporalZoneImage(original,primary));
 const pixel=(x:number,y:number)=>[...first.data.subarray((y*32+x)*3,(y*32+x+1)*3)];
 assert.ok(pixel(6,6)[0]!>200);
 assert.deepEqual(pixel(25,16),[0,0,0]);
 assert.deepEqual(pixel(1,1),[0,0,0]);
 await assert.rejects(maskTemporalZoneImage(original,{...expanded,context:primary.context},undefined,96*1024,false,false,undefined,true));
});


test("frozen local checkout resolves expanded context only for a new scoped observation; historical proof still works",async()=>{
 const local={...sequence,version:2 as const,terminalId:"2",branchId:"1",localReceipt:{provider:"syndata" as const,moduleId:id(20),saleId:"42"}};
 const bounds={left:.1,top:.1,right:.6,bottom:.85};
 const physical=[{x:.25,y:.25},{x:.5,y:.25},{x:.5,y:.75},{x:.25,y:.75}];
 const peer=[{x:.7,y:.25},{x:.9,y:.25},{x:.9,y:.75},{x:.7,y:.75}];
 const proof=parseTemporalZone(id(21),local.zoneId,physical);
 let peerPolygon=peer;
 const admin={from(table:string){
   const filters:Record<string,unknown>={};
   const q={select(){return q;},eq(k:string,v:unknown){filters[k]=v;return q;},limit(){return q;},abortSignal(){return q;},then(resolve:(v:unknown)=>unknown){return Promise.resolve({error:null,data:[{id:id(22),polygon:physical},{id:id(23),polygon:peerPolygon}]}).then(resolve);},async maybeSingle(){
    if(table==="pdv_sale_clips")return {error:null,data:{analysis_zone_id:id(22),status:"ready",expires_at:new Date(Date.now()+60000).toISOString(),requested_start_at:local.startedAt,requested_end_at:local.endedAt}};
    if(table==="camera_zones")return {error:null,data:{camera_profile_id:id(21),polygon:physical}};
    if(table==="billing_accounts")return {error:null,data:{metadata:{pdvAttendedContexts:[{version:1,profileId:id(21),cameraId:local.cameraId,moduleId:local.localReceipt.moduleId,terminalId:local.terminalId,zoneId:local.zoneId,effectiveFrom:"2030-01-01T11:00:00Z",bounds}]}}};
    return {error:null,data:{id:id(21)}};
   }};
   return q;
 }};
 const newZone=await resolveTemporalZone(admin as never,local);
 assert.ok(newZone?.attendedPolygon);
 assert.equal(sameTemporalZone(newZone.context,proof.context),false);
 assert.ok(sameTemporalZone((await resolveTemporalZone(admin as never,local,{expectedContext:newZone.context}))?.context,newZone.context));
 assert.ok(sameTemporalZone((await resolveTemporalZone(admin as never,local,{expectedContext:proof.context}))?.context,proof.context));
 peerPolygon=[{x:.55,y:.25},{x:.9,y:.25},{x:.9,y:.75},{x:.55,y:.75}];
 const fallback=await resolveTemporalZone(admin as never,local);
 assert.ok(sameTemporalZone(fallback?.context,proof.context));
 assert.equal(await resolveTemporalZone(admin as never,local,{expectedContext:newZone.context}),null);
});
