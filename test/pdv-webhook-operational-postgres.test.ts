import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
import {normalizeMiniMarketingReceipt} from "../src/pdv/mini-marketing-webhook-v1";
const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const scope={storeId:"test-store",terminalId:"TEST_POINT"};
const tokenHash="a".repeat(64);
test("operational webhook transaction preserves scope, revision, isolation and pause",async()=>{
 const db=new PGlite();
 try{
  // Minimal isolated schema models existing fiscal tables and the zone resolver;
  // this test does not access production or test the real profile resolver.
  await db.exec(`
   create role anon; create role authenticated; create role service_role bypassrls;
   create table agents(id uuid primary key,organization_id uuid,site_id uuid,status text);
   create table cameras(id uuid primary key,organization_id uuid,site_id uuid);
   create table agent_cameras(agent_id uuid,camera_id uuid,enabled boolean);
   create table agent_pdv_modules(id uuid primary key default gen_random_uuid(),agent_id uuid unique,organization_id uuid,site_id uuid,provider text,branch_code text,
    enabled boolean,paused boolean,activated_at timestamptz,sales_visible_from timestamptz,revision bigint default 1,updated_at timestamptz default now());
   create table agent_pdv_admin_audit(module_id uuid,actor_id uuid,action text,revision bigint);
   create table agent_pdv_terminals(module_id uuid,terminal_id text,camera_id uuid,zone_id uuid,primary key(module_id,terminal_id));
   create table agent_pdv_receipts(module_id uuid,sale_id text,terminal_id text,revision bigint,receipt jsonb,sale_received_at timestamptz,
    received_at timestamptz default now(),primary key(module_id,sale_id));
   create table zone_fixture(organization_id uuid,camera_id uuid,zone_id uuid);
   create function public.pdv_active_local_zone(p_org uuid,p_camera uuid,p_anchor uuid) returns table(zone_id uuid)
   language sql stable as $$select z.zone_id from public.zone_fixture z where z.organization_id=p_org and z.camera_id=p_camera and z.zone_id=p_anchor$$;
   insert into agents values ('${id(1)}','${id(2)}','${id(3)}','online');
   insert into cameras values ('${id(4)}','${id(2)}','${id(3)}');
   insert into agent_cameras values ('${id(1)}','${id(4)}',true);
   insert into zone_fixture values ('${id(2)}','${id(4)}','${id(5)}');
   insert into agent_pdv_modules values ('${id(6)}','${id(1)}','${id(2)}','${id(3)}','mini_marketing','test-store',true,false,now()-interval '1 hour',now()-interval '1 hour');
   insert into agent_pdv_terminals values ('${id(6)}','TEST_POINT','${id(4)}','${id(5)}');
  `);
  await db.exec(readFileSync("infra/pdv-webhook/operational-schema-candidate.sql","utf8"));
  await db.query("insert into public.pdv_webhook_integrations_v1(module_id,terminal_id,token_hash,enabled,projection_enabled,expires_at) values($1,$2,$3,true,true,now()+interval '1 day')",[id(6),scope.terminalId,tokenHash]);
  await db.exec(`
   insert into agents values ('${id(11)}','${id(12)}','${id(13)}','online');
   insert into cameras values ('${id(14)}','${id(12)}','${id(13)}');
   insert into agent_cameras values ('${id(11)}','${id(14)}',true);
   insert into zone_fixture values ('${id(12)}','${id(14)}','${id(15)}');
  `);
  const prepare=(org:string,agent:string,camera:string,zone:string)=>db.query<{id:string}>("select public.pdv_webhook_prepare_v1($1,$2,$3,$4,$5,$6,$7,$8,now()+interval '1 day',$9) id",[org,id(13),agent,camera,zone,"other-store","OTHER_POINT","d".repeat(64),id(16)]);
  await assert.rejects(prepare(id(2),id(11),id(14),id(15)));
  const prepared=(await prepare(id(12),id(11),id(14),id(15))).rows[0]?.id;
  assert.ok(prepared);
  const inactive=(await db.query("select w.enabled,w.projection_enabled,m.enabled as module_enabled,m.paused,m.activated_at from public.pdv_webhook_integrations_v1 w join public.agent_pdv_modules m on m.id=w.module_id where w.id=$1",[prepared])).rows[0];
  assert.deepEqual(inactive,{enabled:false,projection_enabled:false,module_enabled:false,paused:true,activated_at:null});
  await assert.rejects(prepare(id(12),id(11),id(14),id(15)));
  assert.equal((await db.query<{n:number}>("select count(*)::int n from public.agent_pdv_admin_audit where action='provision'")).rows[0]?.n,1);
  const reception=async(o:string,rev:number,enabled:boolean)=>(await db.query<{revision:string}>("select pdv_webhook_set_reception_v1($1,$2,$3,$4,$5,$6)::text revision",[prepared,o,id(13),rev,enabled,id(16)])).rows[0]?.revision;
  await assert.rejects(reception(id(2),1,true));
  assert.equal(await reception(id(12),1,true),"2");
  await assert.rejects(reception(id(12),1,false));
  const receiveOnly=(await db.query("select w.enabled,w.projection_enabled,m.enabled as module_enabled,m.paused,m.activated_at from public.pdv_webhook_integrations_v1 w join public.agent_pdv_modules m on m.id=w.module_id where w.id=$1",[prepared])).rows[0];
  assert.deepEqual(receiveOnly,{enabled:true,projection_enabled:false,module_enabled:false,paused:true,activated_at:null});
  assert.equal(await reception(id(12),2,true),"2");
  assert.equal(await reception(id(12),2,false),"3");
  assert.equal((await db.query<{n:number}>("select count(*)::int n from public.agent_pdv_admin_audit where action='configure'")).rows[0]?.n,2);
  const paid=new Date(Date.now()-60000).toISOString(),started=new Date(Date.now()-90000).toISOString();
  const completed={schema_version:"1.0",event_id:"evt-4",event:"sale.completed",occurred_at:paid,revision:4,store_id:scope.storeId,terminal_id:scope.terminalId,
   sale:{id:"sale-a",started_at:started,completed_at:paid,cancelled_at:null,abandoned_at:null,status:"paid",currency:"BRL",total_amount:500,total_quantity:1,
   items:[{line_id:"1",product_id:"1",barcode:null,name:"Synthetic item",unit:"UN",quantity:1,cancelled_quantity:0,unit_price:500,total_amount:500}],
   payments:[{id:"payment",method:"pix",status:"approved",amount:500,refunded_amount:0,paid_at:paid}]}};
  const accept=async(e:unknown,hash=tokenHash)=>{
   const p=normalizeMiniMarketingReceipt(e,scope);
   return (await db.query<{status:string}>("select public.pdv_webhook_accept_v1($1,$2::jsonb,$3::jsonb) status",[hash,JSON.stringify(e),JSON.stringify(p)])).rows[0]?.status;
  };
  const rows=async()=>(await db.query<{revision:string;receipt:Record<string,unknown>}>("select revision::text,receipt from public.agent_pdv_receipts order by sale_id")).rows;
  const permissions=(await db.query<{anon_execute:boolean;anon_read:boolean;service_execute:boolean}>("select has_function_privilege('anon','public.pdv_webhook_accept_v1(text,jsonb,jsonb)','EXECUTE') anon_execute,has_table_privilege('anon','public.pdv_webhook_events_v1','SELECT') anon_read,has_function_privilege('service_role','public.pdv_webhook_accept_v1(text,jsonb,jsonb)','EXECUTE') service_execute")).rows[0];
  assert.deepEqual(permissions,{anon_execute:false,anon_read:false,service_execute:true});
  assert.equal(await accept(completed,"b".repeat(64)),"unauthorized");
  assert.equal(await accept({...completed,store_id:"wrong"}),"store_forbidden");
  assert.equal(await accept({...completed,terminal_id:"wrong"}),"terminal_forbidden");
  assert.equal(await accept(completed),"accepted_gap");
  assert.equal(await accept(completed),"duplicate");
  assert.equal(await accept({...completed,event_id:"conflicting"}),"conflict");
  assert.equal(await accept({...completed,event_id:"evt-2",revision:2}),"historical");
  assert.equal((await rows()).length,1);
  assert.equal((await rows())[0]?.revision,"4");
  const cancelled={...completed,event_id:"evt-6",event:"payment.updated",revision:6,
   sale:{...completed.sale,status:"cancelled",cancelled_at:paid,payments:[{...completed.sale.payments[0],status:"refunded",refunded_amount:500}]}};
  assert.equal(await accept(cancelled),"accepted_gap");
  assert.equal((await rows())[0]?.revision,"6");
  assert.equal((await rows())[0]?.receipt.isReversed,true);
  await db.exec("update public.pdv_webhook_integrations_v1 set projection_enabled=false where token_hash=repeat('a',64)");
  assert.equal(await accept({...completed,event_id:"evt-b",revision:1,sale:{...completed.sale,id:"sale-b"}}),"accepted");
  assert.equal((await rows()).length,1);
  const held=await db.query<{projection_status:string}>("select projection_status from public.pdv_webhook_events_v1 where event_id='evt-b'");
  assert.equal(held.rows[0]?.projection_status,"held");
  await db.exec("update public.pdv_webhook_integrations_v1 set enabled=false where token_hash=repeat('a',64)");
  assert.equal(await accept({...completed,event_id:"evt-c",revision:7}),"unauthorized");
 }finally{await db.close();}
});
