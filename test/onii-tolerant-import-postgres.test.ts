import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";

// Minimal synthetic authorization/entitlement fixture for the actual RPC, not a
// mock of its validation logic. No real tenant, customer, or sale identifiers.
const org="00000000-0000-4000-8000-000000000001", user="00000000-0000-4000-8000-000000000002",
 module="00000000-0000-4000-8000-000000000003", agent="00000000-0000-4000-8000-000000000004",
 site="00000000-0000-4000-8000-000000000005", camera="00000000-0000-4000-8000-000000000006",
 zone="00000000-0000-4000-8000-000000000007", profile="00000000-0000-4000-8000-000000000008";
const anchor="2020-01-01T12:00:00.000Z", day="2020-01-01";
const paidId="111111111111111111111111", newId="222222222222222222222222";
const receipt={source:"onii",saleId:paidId,terminalId:"1",branchCode:"rubi",sourceTransactionAt:anchor,timestampKind:"transaction_reported_gmt_minus_3",hasPaymentRecord:true,receivedAt:null,openedAt:null,isReversed:false};
const fact=(id:string,status:string,paid:boolean)=>({sourceSaleId:id,status,sourceTransactionAt:anchor,
 paidCents:paid?"1000":null,paidQuantityMilli:paid?"1000":null,paymentMethod:paid?"pix":null});

test("Onii actual RPC tolerates new statuses without publishing unpaid receipts; idempotency, authorization and atomicity remain",async()=>{
 const db=new PGlite();
 try{
  await db.exec(`
   create role anon; create role authenticated; create role service_role bypassrls;
   create table organization_members(organization_id uuid,user_id uuid,role text);
   create table agent_pdv_modules(id uuid primary key,organization_id uuid,provider text,enabled boolean,paused boolean,activated_at timestamptz,token_hash text,config jsonb,agent_id uuid,site_id uuid,branch_code text,sales_visible_from timestamptz);
   create table agent_pdv_terminals(module_id uuid,terminal_id text,camera_id uuid,zone_id uuid);
   create table cameras(id uuid,organization_id uuid,site_id uuid,pairing_status text);
   create table camera_entitlements(camera_id uuid,organization_id uuid,period_starts_at timestamptz,period_ends_at timestamptz,monitoring_allowed boolean,plan_code text,clip_enabled boolean);
   create table camera_zones(id uuid,organization_id uuid,zone_type text,camera_profile_id uuid);
   create table camera_profiles(id uuid,camera_id uuid,organization_id uuid,is_active boolean);
   create table agent_cameras(camera_id uuid,agent_id uuid,enabled boolean);
   create table agents(id uuid,organization_id uuid,site_id uuid,status text);
   create table pdv_legal_camera_bindings(organization_id uuid,camera_id uuid);
   create table billing_invoice_items(invoice_id uuid,organization_id uuid,camera_id uuid,plan_code text,service_start timestamptz,service_end timestamptz);
   create table billing_invoices(id uuid,organization_id uuid,status text,paid_at timestamptz);
   create table onii_daily_facts(module_id uuid,local_date date,sale_id text,fact jsonb,primary key(module_id,sale_id));
   create table agent_pdv_receipts(module_id uuid,sale_id text,terminal_id text,revision integer,receipt jsonb,sale_received_at timestamptz,primary key(module_id,sale_id));
   insert into organization_members values('${org}','${user}','owner');
   insert into agent_pdv_modules values('${module}','${org}','onii',true,false,'2019-01-01',null,'{"kind":"onii_daily_file_v1"}','${agent}','${site}','rubi','2019-01-01');
   insert into agent_pdv_terminals values('${module}','1','${camera}','${zone}');
   insert into cameras values('${camera}','${org}','${site}','paired');
   insert into camera_entitlements values('${camera}','${org}','2019-01-01','2021-01-01',true,'intensive',true);
   insert into camera_zones values('${zone}','${org}','service','${profile}');
   insert into camera_profiles values('${profile}','${camera}','${org}',true);
   insert into agent_cameras values('${camera}','${agent}',true);
   insert into agents values('${agent}','${org}','${site}','online');
  `);
  // Install both old and new versions: the test protects the additive migration path.
  await db.exec(readFileSync("supabase/migrations/20261220122135_onii_expired_transaction_status.sql","utf8"));
  await db.exec(readFileSync("supabase/migrations/20261222033000_onii_tolerant_daily_import.sql","utf8"));
  await db.exec(readFileSync("supabase/migrations/20261224125900_onii_visit_channel.sql","utf8"));
  const rows=[{fact:fact(paidId,"Sucesso",true),receipt},{fact:fact(newId,"Validar",false),receipt:null}];
  const send=async(payload:unknown,who=user)=>(await db.query<{result:Record<string,number>}>("select public.import_onii_daily_sales($1::uuid,$2::uuid,$3::uuid,$4::date,$5::jsonb) result",[org,module,who,day,JSON.stringify(payload)])).rows[0].result;
  await assert.rejects(()=>send(rows,"00000000-0000-4000-8000-000000000099"),/onii_forbidden/);
  await assert.rejects(()=>send([rows[0],{fact:fact(newId,"Validar",true),receipt:null}]),/onii_unpaid_receipt/);
  await assert.rejects(()=>send([rows[0],{fact:fact(newId,"Validar",false),receipt}]),/onii_unpaid_receipt/);
  await assert.rejects(()=>send([rows[0],{fact:fact(newId,"",false),receipt:null}]),/onii_invalid_fact/);
  assert.equal((await db.query<{count:number}>("select count(*)::int count from agent_pdv_receipts")).rows[0].count,0);
  assert.deepEqual(await send(rows),{added:2,existing:0,published:1,unpaid:1,outsideScope:0});
  assert.deepEqual(await send(rows),{added:0,existing:2,published:0,unpaid:1,outsideScope:0});
  assert.equal((await db.query<{count:number}>("select count(*)::int count from agent_pdv_receipts")).rows[0].count,1);
  assert.equal((await db.query<{status:string}>("select fact->>'status' status from onii_daily_facts where sale_id=$1",[newId])).rows[0].status,"Validar");
  await assert.rejects(()=>send([rows[0],{fact:fact(newId,"Pendente",false),receipt:null}]),/onii_snapshot_conflict/);
  const privileges=await db.query<{a:boolean;u:boolean;s:boolean}>("select has_function_privilege('anon','public.import_onii_daily_sales(uuid,uuid,uuid,date,jsonb)','execute') a,has_function_privilege('authenticated','public.import_onii_daily_sales(uuid,uuid,uuid,date,jsonb)','execute') u,has_function_privilege('service_role','public.import_onii_daily_sales(uuid,uuid,uuid,date,jsonb)','execute') s");
  assert.deepEqual(privileges.rows[0],{a:false,u:false,s:true});
  const inspect=async()=> (await db.query<{sale_id:string;review_channel:string|null}>(
    "select sale_id,review_channel from onii_daily_facts order by sale_id")).rows.map(x=>x.review_channel);
  assert.deepEqual(await inspect(),[null,null]);
  const extra=(id:string,ch:string)=>({fact:fact(id,"Pendente",false),receipt:null,reviewChannel:ch});
  const disabled=[...rows,extra("3".repeat(24),"tef")];
  await send(disabled);
  assert.deepEqual(await inspect(),[null,null,null]);
  await db.exec(`update agent_pdv_modules set config=config||'{"oniiVisitReview":{"enabled":true,"version":1}}'`);
  const paid2="4".repeat(24);
  const extended=[...disabled,{fact:fact(paid2,"Sucesso",true),receipt:{...receipt,saleId:paid2},reviewChannel:"ecommerce"},
    extra("5".repeat(24),"tef"),extra("6".repeat(24),"unknown"),extra("7".repeat(24),"not-a-channel")];
  await assert.rejects(()=>send(extended,"00000000-0000-4000-8000-000000000099"),/onii_forbidden/);
  await assert.rejects(()=>send([...extended,{fact:fact("8".repeat(24),"Recusada",false),receipt}]),/onii_unpaid_receipt/);
  assert.deepEqual(await inspect(),[null,null,null]);
  assert.deepEqual(await send(extended),{added:4,existing:3,published:1,unpaid:5,outsideScope:0});
  const expected=[null,null,null,"ecommerce","tef","unknown",null];
  assert.deepEqual(await inspect(),expected);
  const replay=extended.map(x=>({...x,reviewChannel:"tef"}));
  assert.deepEqual(await send(replay),{added:0,existing:7,published:0,unpaid:5,outsideScope:0});
  assert.deepEqual(await inspect(),expected);
  assert.equal((await db.query("select 1 from agent_pdv_receipts where receipt ? 'reviewChannel'")).rows.length,0);
  await db.exec(readFileSync("supabase/rollback/rollback_20261224125900_onii_visit_channel.sql","utf8"));
  assert.equal((await send([...extended,extra("9".repeat(24),"tef")])).added,1);
  assert.deepEqual(await inspect(),[...expected,null]);
 }finally{await db.close();}
});
