import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { Configuration, Provision } from "../src/lib/pdv-module-config";

const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const binding={terminalId:"1",cameraId:id(5),zoneId:id(7)};
const settings={host:"127.0.0.1",port:3041,database:"ERP",driver:"modern",charset:"UTF8",pollSeconds:30};
test("PDV config rejects public targets, credentials, duplicate zones and invalid stores",()=>{
  const base={moduleId:id(10),revision:1,...settings,bindings:[binding]};
  assert.equal(Configuration.safeParse(base).success,true);
  for(const v of [{host:"8.8.8.8"},{database:"external:db"},{password:"secret"},{bindings:[binding,binding]},
    {bindings:[binding,{...binding,terminalId:"2",zoneId:id(8),cameraId:id(15)}]}]){
    assert.equal(Configuration.safeParse({...base,...v}).success,false);
  }
  assert.equal(Provision.safeParse({agentId:id(4),branch:"2147483648"}).success,false);
  const shifted={...base,bindings:[{...binding,terminalId:"2"}],sessionTerminalMap:{"3":"2","4":"2"}};
  assert.equal(Configuration.safeParse(shifted).success,true);
  for(const invalid of [{},{"03":"2"},{"3":"1"},{"2147483648":"2"},{"3":2}])
    assert.equal(Configuration.safeParse({...shifted,sessionTerminalMap:invalid}).success,false);
});
test("PDV draft: scoped provisioning, activation, exact idempotency and audit",async()=>{
  const db=new PGlite();
  try{
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table organizations(id uuid primary key);
      create table sites(id uuid primary key,organization_id uuid);
      create table agents(id uuid primary key,organization_id uuid,site_id uuid,status text,platform text);
      create table agent_installation_keys(agent_id uuid primary key);
      create table cameras(id uuid primary key,organization_id uuid,site_id uuid);
      create table camera_profiles(id uuid primary key,camera_id uuid,organization_id uuid,is_active boolean);
      create table camera_zones(id uuid primary key,camera_profile_id uuid,organization_id uuid,zone_type text);
      insert into organizations values ('${id(1)}'),('${id(11)}');
      insert into sites values ('${id(2)}','${id(1)}'),('${id(12)}','${id(11)}');
      insert into agents values ('${id(4)}','${id(1)}','${id(2)}','online','win32');
      insert into agent_installation_keys values ('${id(4)}');
      insert into cameras values ('${id(5)}','${id(1)}','${id(2)}'),('${id(15)}','${id(11)}','${id(12)}');
      insert into camera_profiles values ('${id(6)}','${id(5)}','${id(1)}',true),('${id(16)}','${id(15)}','${id(11)}',true);
      insert into camera_zones values ('${id(7)}','${id(6)}','${id(1)}','service'),('${id(8)}','${id(6)}','${id(1)}','service'),('${id(17)}','${id(16)}','${id(11)}','service');
    `);
    await db.exec(await readFile(new URL("../pdv-connector/backend-schema-draft.sql",import.meta.url),"utf8"));
    const q=async(sql:string,params:unknown[]=[]) => (await db.query<{value:unknown}>(sql,params)).rows[0]?.value;
    const module=await q("select agent_pdv_provision($1,$2,$3) as value",[id(4),"1",id(3)]);
    assert.equal(typeof module,"string");
    const hash="a".repeat(64);
    const enroll=(h:string,m:unknown=module)=>q("select agent_pdv_enroll($1,$2,$3,$4,$5) as value",[id(4),id(1),id(2),h,m]);
    assert.equal(await enroll(hash),module);
    assert.equal(await enroll(hash),module);
    assert.equal(await enroll("b".repeat(64)),null);
    assert.equal(await enroll(hash,id(999)),null);
    const cfg=JSON.stringify({...settings,adapterRevision:"pilot-1"});
    const configure=(bindings:unknown[],rev=1)=>q("select agent_pdv_configure($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7) as value",
      [module,id(1),id(2),rev,cfg,JSON.stringify(bindings),id(3)]);
    await assert.rejects(configure([{...binding,cameraId:id(15),zoneId:id(17)}]));
    assert.equal(Number(await configure([binding,{...binding,terminalId:"2",zoneId:id(8)}])),2);
    const state=await q("select agent_pdv_control($1) as value",[hash]) as {paused:boolean,pilot:{activatedAt:string|null}};
    assert.equal(state.paused,true);
    assert.equal(state.pilot.activatedAt,null);
    const resume=()=>q("select agent_pdv_set_paused($1,$2,$3,$4,$5,$6) as value",[module,id(1),id(2),2,false,id(3)]);
    await assert.rejects(resume());
    assert.equal(await q("select agent_pdv_ready($1,$2) as value",[hash,1]),false);
    assert.equal(await q("select agent_pdv_ready($1,$2) as value",["b".repeat(64),2]),false);
    assert.equal(await q("select agent_pdv_ready($1,$2) as value",[hash,2]),true);
    assert.equal(Number(await resume()),3);
    const active=await q("select agent_pdv_control($1) as value",[hash]) as {pilot:{activatedAt:string}};
    const receipt={source:"syndata",branchCode:"1",terminalId:"1",saleId:"TEST",receivedAt:active.pilot.activatedAt,
      openedAt:active.pilot.activatedAt,reversedAt:null,hasPaymentRecord:true,isReversed:false,hasItemCancellation:false,
      registeredUnits:"1.000",cancelledUnits:"0.000",totalAmount:"10.00"};
    const ingest=(r:object,rev=1)=>q("select agent_pdv_ingest($1,3,$2,$3::jsonb) as value",[hash,rev,JSON.stringify(r)]);
    assert.equal(await ingest({...receipt,receivedAt:"2000-01-01T00:00:00Z"}),"outside_pilot");
    assert.equal(await ingest({...receipt,branchCode:"2"}),"scope_mismatch");
    assert.equal(await ingest(receipt),"accepted");
    assert.equal(await ingest(receipt),"accepted");
    assert.equal(await ingest({...receipt,totalAmount:"11.00"}),"revision_conflict");
    assert.equal(await ingest({...receipt,totalAmount:"11.00"},2),"accepted");
    // A detail revision updates the same sale and remains idempotent. It
    // must never reassign a terminal or insert an additional receipt.
    const rich={...receipt,totalAmount:"11.00",fiscalDetails:{version:1,payments:[{lineId:"1",code:"7",label:"PIX",method:"pix",amount:"11.00",change:"0.00",discount:"0.00"}]}};
    assert.equal(await ingest(rich,3),"accepted");
    assert.equal(await ingest(rich,3),"accepted");
    assert.equal(await q("select receipt->'fiscalDetails'->'payments'->0->>'method' as value from agent_pdv_receipts where sale_id='TEST'"),"pix");
    assert.equal(await ingest({...rich,terminalId:"2"},4),"scope_mismatch");
    assert.equal(Number(await q("select count(*) as value from agent_pdv_receipts")),1);
    const recent=(org:string,camera:string,from="2000-01-01T00:00:00Z",to="2100-01-01T00:00:00Z")=>
      q("select agent_pdv_recent_sales($1,$2::uuid[],$3,$4) as value",[org,[camera],from,to]);
    const visible=await recent(id(1),id(5)) as {row:{revision:number};binding:{zone_id:string}}[];
    assert.equal(visible.length,1);
    assert.equal(visible[0].row.revision,3);
    assert.equal(visible[0].binding.zone_id,id(7));
    assert.deepEqual(await recent(id(11),id(5)),[]);
    assert.deepEqual(await recent(id(1),id(15)),[]);
    assert.deepEqual(await recent(id(1),id(5),"2000-01-01T00:00:00Z","2001-01-01T00:00:00Z"),[]);
    assert.equal(await q("select has_function_privilege('authenticated','public.agent_pdv_recent_sales(uuid,uuid[],timestamptz,timestamptz)','EXECUTE') as value"),false);
    await db.exec(await readFile(new URL("../supabase/migrations/20261208153429_agent_pdv_sales_visibility_cutoff.sql",import.meta.url),"utf8"));
    await db.exec(await readFile(new URL("../supabase/migrations/20261208153521_agent_pdv_hourly_sales.sql",import.meta.url),"utf8"));
    const hourStart=new Date(Math.floor(Date.parse(receipt.receivedAt)/3600000)*3600000).toISOString();
    const hourEnd=new Date(Date.parse(hourStart)+3600000).toISOString();
    const hourly=(org:string,camera:string,from=hourStart,to=hourEnd)=>
      q("select agent_pdv_hourly_sales($1,$2::uuid[],$3,$4) as value",[org,[camera],from,to]);
    assert.deepEqual(await hourly(id(1),id(5)),{connected:true,hours:[{slot:0,sales:1}]});
    assert.deepEqual(await hourly(id(11),id(5)),{connected:false,hours:[]});
    assert.deepEqual(await hourly(id(1),id(15)),{connected:false,hours:[]});
    assert.deepEqual(await hourly(id(1),id(5),"2000-01-01T00:00:00Z","2000-01-01T01:00:00Z"),{connected:true,hours:[]});
    for(let i=0;i<55;i++)assert.equal(await ingest({...receipt,saleId:"BATCH-"+i}),"accepted");
    assert.deepEqual(await hourly(id(1),id(5)),{connected:true,hours:[{slot:0,sales:56}]});
    await db.query("update agent_pdv_modules set sales_visible_from=$2::timestamptz+interval '1 second' where id=$1",[module,receipt.receivedAt]);
    assert.deepEqual(await recent(id(1),id(5)),[]);
    assert.deepEqual(await hourly(id(1),id(5)),{connected:true,hours:[]});
    assert.equal(Number(await q("select count(*) as value from agent_pdv_receipts where module_id=$1",[module])),56);
    await db.query("update agent_pdv_modules set sales_visible_from=$2 where id=$1",[module,receipt.receivedAt]);
    assert.deepEqual(await hourly(id(1),id(5)),{connected:true,hours:[{slot:0,sales:56}]});

    assert.equal(await q("select has_function_privilege('anon','public.agent_pdv_hourly_sales(uuid,uuid[],timestamptz,timestamptz)','EXECUTE') as value"),false);
    assert.equal(await q("select has_function_privilege('authenticated','public.agent_pdv_hourly_sales(uuid,uuid[],timestamptz,timestamptz)','EXECUTE') as value"),false);
    assert.equal(Number(await q("select count(*) as value from agent_pdv_admin_audit")),3);
    assert.equal(await q("select has_function_privilege('authenticated','public.agent_pdv_ingest(text,bigint,bigint,jsonb)','EXECUTE') as value"),false);

    // Regression for profile updates: use the actual production resolver and
    // fiscal RPC migration, not a mock of the old active-profile predicate.
    await db.exec(`
      alter table camera_zones add column name text;
      alter table camera_zones add column polygon jsonb;
      update camera_zones set name=case when id='${id(7)}' then 'Caixa 1' when id='${id(8)}' then 'Caixa 2' else 'Outro' end,
        polygon='[{"x":0.1,"y":0.1},{"x":0.5,"y":0.1},{"x":0.5,"y":0.5}]';
      create table pdv_legal_camera_bindings(organization_id uuid,camera_id uuid,zone_id uuid,status text);
      insert into camera_profiles values ('${id(60)}','${id(5)}','${id(1)}',false),('${id(61)}','${id(5)}','${id(1)}',false);
      insert into camera_zones(id,camera_profile_id,organization_id,zone_type,name,polygon) values
        ('${id(62)}','${id(60)}','${id(1)}','service','Caixa 1','[{"x":0.2,"y":0.1},{"x":0.6,"y":0.1},{"x":0.6,"y":0.5}]'),
        ('${id(63)}','${id(60)}','${id(1)}','service','Caixa 2','[{"x":0.6,"y":0.1},{"x":0.9,"y":0.1},{"x":0.9,"y":0.5}]');
    `);
    const continuity=await readFile(new URL("../supabase/migrations/20261209175311_pdv_versioned_local_receipt_zone_continuity.sql",import.meta.url),"utf8");
    const resolver=continuity.slice(continuity.indexOf("create function public.pdv_active_local_zone("),continuity.indexOf("create function public.pdv_freeze_local_clip_zone("));
    const guard=continuity.slice(continuity.indexOf("create function public.pdv_guard_profile_continuity("),continuity.indexOf("-- Version-aware server action"));
    await db.exec(resolver+guard);
    await db.exec(await readFile(new URL("../supabase/migrations/20261209194858_pdv_fiscal_authorization_profile_continuity.sql",import.meta.url),"utf8"));
    const before=await q("select agent_pdv_control($1)->'config'->'bindings' as value",[hash]);
    await db.exec(`begin; set local monitoria.pdv_versioned_activation='on';
      update camera_profiles set is_active=(id='${id(60)}') where camera_id='${id(5)}';
      commit;`);
    assert.deepEqual(await q("select agent_pdv_control($1)->'config'->'bindings' as value",[hash]),before);
    assert.equal(await ingest(rich,3),"accepted");
    assert.equal(await ingest({...receipt,saleId:"AFTER-PROFILE-1"}),"accepted");
    const after2={...receipt,saleId:"AFTER-PROFILE-2",terminalId:"2"};
    assert.equal(await ingest(after2),"accepted");
    assert.equal(await ingest(after2),"accepted");
    assert.equal(await ingest({...after2,terminalId:"foreign"}),"scope_mismatch");
    assert.equal(await ingest({...after2,branchCode:"99"}),"scope_mismatch");
    assert.equal(Number(await q("select count(*) as value from agent_pdv_receipts where module_id=$1",[module])),58);
    await assert.rejects(db.exec(`begin; set local monitoria.pdv_versioned_activation='on';
      update camera_profiles set is_active=(id='${id(61)}') where camera_id='${id(5)}';
      commit;`),/pdv_profile_zone_mapping_required/);
    await db.exec("rollback;");
    assert.equal(await q("select is_active as value from camera_profiles where id=$1",[id(60)]),true);
    assert.deepEqual(await q("select agent_pdv_control($1)->'config'->'bindings' as value",[hash]),before);
    assert.equal(await ingest(after2),"accepted");
    assert.equal(Number(await q("select agent_pdv_set_paused($1,$2,$3,$4,$5,$6) as value",[module,id(1),id(2),3,true,id(3)])),4);
    assert.equal(await ingest(receipt),"unauthorized");

    // Another physical installation can share the source branch number, but
    // its explicitly approved turn mapping must never modify the first one.
    const legacyConfig=await q("select agent_pdv_control($1)->'config' as value",[hash]);
    await db.exec(await readFile(new URL("../supabase/migrations/20261219203137_pdv_syndata_explicit_session_terminal_map.sql",import.meta.url),"utf8"));
    assert.deepEqual(await q("select agent_pdv_control($1)->'config' as value",[hash]),legacyConfig);
    await db.exec(`insert into sites values ('${id(70)}','${id(1)}');
      insert into agents values ('${id(71)}','${id(1)}','${id(70)}','online','win32');
      insert into agent_installation_keys values ('${id(71)}');
      insert into cameras values ('${id(72)}','${id(1)}','${id(70)}');
      insert into camera_profiles values ('${id(73)}','${id(72)}','${id(1)}',true);
      insert into camera_zones(id,camera_profile_id,organization_id,zone_type,name,polygon) values
        ('${id(74)}','${id(73)}','${id(1)}','service','Caixa 2','[{"x":0.2,"y":0.1},{"x":0.6,"y":0.1},{"x":0.6,"y":0.5}]');`);
    const second=await q("select agent_pdv_provision($1,'1',$2) as value",[id(71),id(3)]);
    assert.equal(typeof second,"string");
    const secondHash="c".repeat(64);
    assert.equal(await q("select agent_pdv_enroll($1,$2,$3,$4,$5) as value",[id(71),id(1),id(70),secondHash,second]),second);
    const secondBindings=[{terminalId:"2",cameraId:id(72),zoneId:id(74)}];
    const setSessions=(map:unknown)=>q("select agent_pdv_configure($1,$2,$3,1,$4::jsonb,$5::jsonb,$6) as value",
      [second,id(1),id(70),JSON.stringify({...settings,adapterRevision:"pilot-1",sessionTerminalMap:map}),JSON.stringify(secondBindings),id(3)]);
    for(const invalid of [{},{"03":"2"},{"3":"1"},{"2147483648":"2"},{"3":2},null,[]])
      await assert.rejects(setSessions(invalid),/invalid_session_terminal_map/);
    assert.equal(Number(await setSessions({"3":"2","4":"2"})),2);
    const secondControl=await q("select agent_pdv_control($1) as value",[secondHash]) as {paused:boolean,config:{sessionTerminalMap:unknown}};
    assert.equal(secondControl.paused,true);
    assert.deepEqual(secondControl.config.sessionTerminalMap,{"3":"2","4":"2"});
    assert.deepEqual(await q("select agent_pdv_control($1)->'config' as value",[hash]),legacyConfig);
    assert.equal(Number(await q("select count(*) as value from agent_pdv_receipts where module_id=$1",[module])),58);
    assert.equal(Number(await q("select count(*) as value from agent_pdv_receipts where module_id=$1",[second])),0);
    assert.equal(await q("select has_function_privilege('authenticated','public.agent_pdv_configure(uuid,uuid,uuid,bigint,jsonb,jsonb,uuid)','EXECUTE') as value"),false);
  }finally{await db.close();}
});
