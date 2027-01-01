import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
import {linkedReviewState,receiptChannels,type LinkedReview as Review} from "../src/pdv-legal/rubi-human-review";

const id=(n:number)=>"80000000-0000-4000-8000-"+String(n).padStart(12,"0");
const sale=(n:number)=>String(n).padStart(24,"a");
const channelMigration="20270101040325_rubi_period_unclassified_receipts.sql";
const migration="20261231215100_rubi_period_receipt_links.sql";

test("Rubi manual receipts use exact private evidence, exclusive ownership, versioned correction and reversible rollout",async t=>{
 // Exercise the actual cutover and prior-day boundary regardless of CI date.
 const now=Date.now.bind(Date),offset=Date.parse("2027-01-01T15:00:00Z")-now();
 t.mock.method(Date,"now",()=>now()+offset);
 const db=new PGlite();
 const sql=(s:string)=>db.exec(s);
 const query=async<T>(s:string,params:unknown[]=[])=> (await db.query<{v:T}>(s,params)).rows[0].v;
 const apply=(name:string)=>sql("begin;"+readFileSync("supabase/migrations/"+name,"utf8")+"commit;");
 const dateOf=(n:number)=>n===13?"2026-12-30":"2026-12-31";
 const start=(n:number)=>dateOf(n)+"T12:30:00-03:00";
 const end=(n:number)=>dateOf(n)+"T12:32:00-03:00";
 const session=(n:number)=>sql(`
  insert into public.operational_sessions values('${id(n)}','${id(1)}','${id(2)}','${id(3)}','${start(n)}','${end(n)}',1,'completed','visitor_stay',now());
  insert into public.events values('${id(n+100)}','${id(n)}','${id(1)}','${id(2)}','${id(3)}','${id(7)}',1,'${start(n)}','${end(n)}',null,null,now(),null,now()+interval '10 days');
  insert into public.operational_session_events values('${id(n+200)}','${id(n+100)}','${id(n)}','${id(1)}',1,'other');
 `);
 async function purchase(n:number,day:string,channel:string,status="Sucesso",q="1000",occurrences=2,amount=950){
  const sid=sale(n),at=day+"T08:10:00-03:00",paidQuantityMilli=String(Number(q)*occurrences);
  const fact={status,sourceSaleId:sid,sourceTransactionAt:at,paidCents:String(amount),paidQuantityMilli,
   attemptedQuantityMilli:paidQuantityMilli,items:[{name:"Item "+n,sku:"internal",quantityMilli:q,occurrences}]};
  const receipt={saleId:sid,source:"onii",terminalId:"T1",branchCode:"branch",timestampKind:"transaction_reported_gmt_minus_3",
   sourceTransactionAt:at,isReversed:false,hasPaymentRecord:true,cancelledUnits:"0.000",
   registeredUnits:(Number(paidQuantityMilli)/1000).toFixed(3),totalAmount:(amount/100).toFixed(2)};
  await db.query("insert into public.onii_daily_facts values($1,$2,$3,$4,$5)",[id(5),day,sid,channel,JSON.stringify(fact)]);
  if(status==="Sucesso")await db.query("insert into public.agent_pdv_receipts values($1,'T1',$2,$3,1,$4)",[id(5),sid,JSON.stringify(receipt),at]);
 }
 function invoke(n:number,v:number,prev:Review|null=null,links:string[]|null=null,comparable=false,
     decision="checked",units:number|null=0,actor=8){
  const extras=v===1?"":v===2?",null,null":",null,null,$5::text[],$6::boolean";
  const args:unknown[]=[prev?.source??null,prev?.version??null,prev?decision:null,prev?units:null];
  if(v===3)args.push(links,comparable);
  return query<unknown>(`select public.rubi_period_human_review_v${v}(
   '${id(1)}','${id(2)}','${id(3)}','${id(4)}','${id(5)}','T1','${id(7)}','${id(actor)}','${id(n)}',
   '${dateOf(n)}','${start(n)}','${end(n)}',repeat('b',64),$1::text,$2::integer,$3::text,$4::integer${extras}) as v`,args);
 }
 const read=async(n=9)=>linkedReviewState.parse(await invoke(n,3));
 const pick=(review:Review,n:number)=>{const c=review.choices.find(v=>v.items[0].name==="Item "+n);assert.ok(c);return c;};
 const claims=()=>query<number>("select count(*)::int v from private.rubi_period_receipt_claims");
 const saved={state:"saved"},conflict={state:"conflict"},claimed={state:"claimed"};
 try{
  await sql(`
   create role anon; create role authenticated; create role service_role bypassrls;
   create schema private; grant usage on schema private to service_role;
   create table public.organization_members(organization_id uuid,user_id uuid);
   create table public.agent_pdv_modules(id uuid primary key,organization_id uuid,site_id uuid,provider text,enabled boolean,
    paused boolean,activated_at timestamptz,sales_visible_from timestamptz,config jsonb,revision bigint,branch_code text);
   create table public.agent_pdv_terminals(module_id uuid,terminal_id text,camera_id uuid);
   create table public.operational_sessions(id uuid primary key,organization_id uuid,site_id uuid,camera_id uuid,
    started_at timestamptz,ended_at timestamptz,chapter_count int,status text,session_type text,updated_at timestamptz);
   create table public.events(id uuid primary key,operational_session_id uuid,organization_id uuid,site_id uuid,camera_id uuid,
    profile_id uuid,profile_version int,started_at timestamptz,ended_at timestamptz,human_verdict text,corrected_event_type text,
    updated_at timestamptz,deleted_at timestamptz,expires_at timestamptz);
   create table public.operational_session_events(id uuid,event_id uuid,session_id uuid,organization_id uuid,chapter_order int,chapter_type text);
   create table public.onii_daily_facts(module_id uuid,local_date date,sale_id text,review_channel text,fact jsonb);
   create table public.agent_pdv_receipts(module_id uuid,terminal_id text,sale_id text,receipt jsonb,revision int,sale_received_at timestamptz);
   grant all on all tables in schema public to service_role;
   insert into public.organization_members values('${id(1)}','${id(8)}'),('${id(1)}','${id(20)}'),('${id(11)}','${id(21)}');
   insert into public.agent_pdv_modules values('${id(5)}','${id(1)}','${id(2)}','onii',true,false,now()-interval '30 days',null,
    '{"kind":"onii_daily_file_v1","oniiVisitReview":{"version":1,"enabled":true}}',1,'branch');
   insert into public.agent_pdv_terminals values('${id(5)}','T1','${id(4)}');
  `);
  for(const n of [9,12,13])await session(n);
  await purchase(1,"2026-12-31","tef");
  await purchase(2,"2026-12-30","ecommerce");
  await purchase(3,"2026-12-31","ecommerce","Sucesso","500",2);
  await purchase(4,"2026-12-30","tef");
  await purchase(5,"2026-12-29","ecommerce");
  await purchase(6,"2026-12-31","unknown","Sucesso","3000",2,3344);
  await purchase(7,"2026-12-31","tef","Cancelada");
  await purchase(8,"2026-12-31","ecommerce","Pendente");
  await apply("20261231201258_rubi_period_human_review.sql");
  await apply("20261231212700_rubi_period_human_movements.sql");
  await sql("set role service_role");
  const legacy=await invoke(9,2) as Review;
  assert.deepEqual(await invoke(9,2,legacy),saved);
  const baseline=await invoke(9,2);
  await sql("reset role");
  await apply(migration);
  await sql("set role service_role");
  const old=await read();
  assert.equal(old.choices.length,3);
  await sql("reset role");
  const drift=async(path:string)=>{
   await sql("begin; alter function private.rubi_period_receipt_options(uuid,uuid,text,uuid,date) security definer;");
   try{await assert.rejects(sql(readFileSync(path,"utf8")),/rubi_receipt_options_changed/);}
   finally{await sql("rollback");}
  };
  await t.test("reject scope drift before a forward change",()=>drift("supabase/migrations/"+channelMigration));
  await apply(channelMigration);
  await t.test("reject scope drift before rollback",()=>drift("supabase/rollback/rollback_"+channelMigration));
  for(const role of ["anon","authenticated","service_role"]){
   for(const fn of ["rubi_period_human_review_v3","rubi_period_linked_review_core","rubi_period_receipt_options"]){
    assert.equal(await query<boolean>(`select has_function_privilege('${role}',oid,'EXECUTE') v from pg_proc where proname='${fn}'`),role==="service_role");
   }
   assert.equal(await query<boolean>(`select has_table_privilege('${role}','private.rubi_period_receipt_claims','SELECT,INSERT,DELETE') v`),role==="service_role");
  }
  await sql("set role service_role");
  assert.deepEqual(await invoke(9,2),baseline);
  const a=await read(),b=await read(12),prior=await read(13);
  assert.equal(a.source,legacy.source);assert.equal(a.version,1);assert.equal(a.units,0);
  assert.deepEqual(a.links,[]);assert.equal(a.comparable,false);
  assert.deepEqual(a.choices.map(c=>c.items[0].name).sort(),["Item 1","Item 2","Item 3","Item 6"]);
  assert.deepEqual(prior.choices.map(c=>c.items[0].name).sort(),["Item 2","Item 4"]);
  assert.equal(JSON.stringify(a).includes(sale(1)),false);
  const tef=pick(a,1),app=pick(a,2),weight=pick(a,3);
  const unknown=pick(a,6);
  assert.deepEqual(a.choices.filter(c=>c.channel!=="unknown"),old.choices);
  assert.equal(unknown.channel,"unknown");
  assert.equal(receiptChannels[unknown.channel],"Canal não informado");
  assert.equal(unknown.paidQuantityMilli,"6000");assert.equal(unknown.paidCents,"3344");
  assert.equal(linkedReviewState.safeParse({...a,choices:[{...unknown,channel:"applepay"}]}).success,false);
  assert.equal(linkedReviewState.safeParse({...a,choices:[unknown,unknown]}).success,false);
  const isolated=async(run:()=>Promise<void>)=>{
   await sql("begin");
   try{await run();}finally{await sql("rollback");}
  };
  await t.test("private reader only offers the unclassified payment to a closed visit in the same site and local day",()=>isolated(async()=>{
   const choicesFor=(n:number)=>query<boolean>(`select exists(
    select 1 from jsonb_array_elements(private.rubi_period_receipt_options(
     '${id(1)}','${id(5)}','T1','${id(n)}','2026-12-31')) r where r->>'channel'='unknown') v`);
   assert.equal(await choicesFor(9),true);
   assert.equal(await choicesFor(13),false);
   assert.equal(await choicesFor(111),false);
   await sql(`update public.operational_sessions set site_id='${id(20)}' where id='${id(9)}'`);
   assert.equal(await choicesFor(9),false);
   await sql(`update public.operational_sessions set site_id='${id(2)}',status='open' where id='${id(9)}'`);
   assert.equal(await choicesFor(9),false);
  }));
  const revertChannel=()=>sql("reset role;"+readFileSync("supabase/rollback/rollback_"+channelMigration,"utf8")+"set role service_role;");
  await t.test("same-day paid choices stay separate from prior app orders",()=>isolated(async()=>{
   // Synthetic distribution. The previous day's orders do not count toward this day's sales.
   for(let i=100;i<134;i++)await purchase(i,"2026-12-31","tef");
   for(let i=134;i<166;i++)await purchase(i,"2026-12-31","ecommerce");
   for(let i=166;i<208;i++)await purchase(i,"2026-12-30","ecommerce");
   await purchase(20,"2026-12-30","unknown");
   await purchase(21,"2026-12-31","unknown","Pendente");
   await purchase(22,"2026-12-31","unknown","Cancelada");
   for(let i=23;i<=26;i++)await purchase(i,"2026-12-31","unknown");
   await purchase(27,"2026-12-31","unknown","Sucesso","1000",1,0);
   await purchase(28,"2026-12-31","applepay");
   await sql(`update public.agent_pdv_receipts set receipt=receipt||'{"isReversed":true}' where sale_id='${sale(23)}';
    update public.agent_pdv_receipts set receipt=receipt||'{"cancelledUnits":"1.000"}' where sale_id='${sale(24)}';
    update public.agent_pdv_receipts set receipt=receipt||'{"hasPaymentRecord":false}' where sale_id='${sale(25)}';
    delete from public.agent_pdv_receipts where sale_id='${sale(26)}';`);
   const {choices}=await read();
   assert.equal(choices.length,112);
   assert.equal(choices.filter(c=>c.channel==="tef").length,35);
   assert.equal(choices.filter(c=>c.channel==="ecommerce"&&c.at.startsWith("2026-12-30")).length,43);
   assert.equal(choices.filter(c=>c.channel==="ecommerce"&&c.at.startsWith("2026-12-31")).length,33);
   assert.deepEqual(choices.filter(c=>c.channel==="unknown"),[unknown]);
   await revertChannel();
   assert.deepEqual((await read()).choices,choices.filter(c=>c.channel!=="unknown"));
  }));
  await t.test("unknown selection requires a unique session key, scoped access and unexpired evidence",()=>isolated(async()=>{
   assert.equal(await invoke(9,3,a,[unknown.key,unknown.key]),null);
   assert.equal(await invoke(9,3,a,[unknown.key],false,"checked",6,21),null);
   assert.deepEqual(await invoke(12,3,b,[unknown.key]),conflict);
   await sql("update public.agent_pdv_modules set paused=true");
   assert.equal(await invoke(9,3),null);
   await sql(`update public.agent_pdv_modules set paused=false;
    update public.events set expires_at=now()-interval '1 second' where operational_session_id='${id(12)}'`);
   assert.equal(await invoke(12,3),null);
   assert.equal(await invoke(12,3,b,[pick(b,6).key]),null);
   assert.equal(await claims(),0);
  }));
  await t.test("unknown link is exclusive, correctable and retained in history",()=>isolated(async()=>{
   const key=pick(b,6).key;
   assert.deepEqual(await invoke(9,3,a,[unknown.key],false,"checked",4),saved);
   assert.deepEqual(await invoke(9,3,a,[unknown.key],false,"checked",4),saved);
   const owner=await read();
   assert.equal(owner.version,2);assert.equal(owner.units,4);assert.equal(owner.comparable,false);
   assert.deepEqual(owner.links,[unknown.key]);
   assert.equal(pick(await read(12),6).claimed,true);
   assert.deepEqual(await invoke(12,3,b,[key]),claimed);
   assert.deepEqual(await invoke(9,3,owner,[app.key],false,"recheck",4),saved);
   assert.deepEqual((await read()).links,[app.key]);
   assert.deepEqual(await invoke(13,3,prior,[pick(prior,2).key]),claimed);
   assert.deepEqual(await invoke(12,3,b,[key]),saved);
   assert.equal(await claims(),2);
   await revertChannel();
   assert.equal((await read(12)).changed,true);
   assert.deepEqual((await read()).links,[app.key]);
   assert.equal(await claims(),2);
   assert.deepEqual(await query<string[]>("select receipt_links v from private.rubi_period_human_reviews where session_id='"+id(9)+"' and version=2"),[unknown.key]);
  }));
  await t.test("duplicate facts and corrected receipts cannot silently reassign the sale",()=>isolated(async()=>{
   await sql(`update public.agent_pdv_receipts set revision=2 where sale_id='${sale(6)}'`);
   assert.deepEqual(await invoke(9,3,a,[unknown.key]),conflict);
   await sql(`insert into public.onii_daily_facts select * from public.onii_daily_facts where sale_id='${sale(6)}'`);
   assert.deepEqual((await read()).choices,[]);
   assert.equal(await claims(),0);
  }));
  assert.deepEqual(Object.keys(tef).sort(),["at","channel","claimed","items","key","paidCents","paidQuantityMilli"]);
  assert.deepEqual(tef.items,[{name:"Item 1",quantityMilli:"1000",occurrences:2}]);
  assert.equal(tef.paidQuantityMilli,"2000");assert.equal(tef.paidCents,"950");
  assert.notEqual(tef.key,pick(b,1).key);assert.notEqual(app.key,pick(prior,2).key);
  assert.equal(await invoke(9,3,a,null),null);
  assert.equal(await invoke(9,3,a,[],true),null);
  assert.equal(await invoke(9,3,a,[app.key,app.key]),null);
  assert.equal(await invoke(9,3,a,[app.key],false,"recheck",null),null);
  assert.equal(await invoke(9,3,a,[app.key],false,"unclear"),null);
  assert.equal(await invoke(9,3,a,[app.key],true,"checked",1,21),null);
  assert.equal(await invoke(9,3,a,[weight.key],true),null);
  assert.deepEqual(await invoke(9,3,a,[pick(b,1).key]),conflict);
  assert.deepEqual(await invoke(9,3,a,[app.key,tef.key],true),saved);
  assert.deepEqual(await invoke(9,3,a,[tef.key,app.key],true),saved);
  assert.deepEqual(await invoke(9,3,a,[tef.key],true),conflict);
  const linked=await read();
  assert.equal(linked.version,2);assert.equal(linked.comparable,true);assert.equal(linked.units,0);
  assert.deepEqual(linked.links,[tef.key,app.key].sort());assert.equal(await claims(),2);
  for(const v of [1,2])assert.deepEqual(await invoke(9,v,linked),conflict);
  assert.equal((await read(12)).source,b.source);
  assert.equal(pick(await read(12),1).claimed,true);assert.equal(pick(linked,1).claimed,false);
  assert.deepEqual(await invoke(12,3,b,[pick(b,3).key,pick(b,1).key]),claimed);
  assert.deepEqual(await invoke(13,3,prior,[pick(prior,2).key]),claimed);
  assert.equal((await read(12)).version,0);
  // PGlite is single-session. Force an actual duplicate PK at the boundary
  // between the optimistic availability check and insertion of a new claim.
  await sql(`reset role;
   create function private.test_late_claim() returns trigger language plpgsql as $test$
   begin
    if pg_trigger_depth()=1 then
     insert into private.rubi_period_receipt_claims values(new.module_id,new.receipt_ref,new.session_id,new.version);
    end if;
    return new;
   end $test$;
   create trigger test_late_claim before insert on private.rubi_period_receipt_claims
    for each row execute function private.test_late_claim();
   set role service_role;`);
  assert.deepEqual(await invoke(9,3,linked,[app.key],false,"recheck",2),claimed);
  assert.deepEqual(await read(),linked);assert.equal(await claims(),2);
  await sql("reset role;drop trigger test_late_claim on private.rubi_period_receipt_claims;set role service_role");
  assert.deepEqual(await invoke(9,3,linked,[app.key],false,"recheck",2),saved);
  assert.deepEqual(await invoke(12,3,b,[pick(b,3).key,pick(b,1).key]),saved);
  assert.equal(await claims(),3);
  const owner=await read(),other=await read(12);
  await sql(`update public.agent_pdv_receipts set revision=2 where sale_id='${sale(2)}'`);
  const changed=await read();
  assert.equal(changed.changed,true);assert.deepEqual(changed.links,[]);assert.equal(changed.units,null);
  assert.equal((await read(12)).changed,false);
  assert.notEqual(pick(changed,2).key,app.key);
  assert.deepEqual(await invoke(9,3,owner,[app.key]),conflict);
  assert.deepEqual(await invoke(9,2,changed),conflict);
  const newPrior=await read(13);
  assert.deepEqual(await invoke(13,3,newPrior,[pick(newPrior,2).key]),claimed);
  assert.deepEqual(await invoke(9,3,changed,[]),saved);
  assert.deepEqual(await invoke(13,3,newPrior,[pick(newPrior,2).key]),saved);
  assert.deepEqual(await invoke(12,3,other,[],false,"reopened",null),saved);
  assert.equal(await claims(),1);
  await sql(`update public.onii_daily_facts set fact=jsonb_set(fact,'{items,0,occurrences}','3') where sale_id='${sale(1)}'`);
  const missing=await read();
  assert.deepEqual(missing.choices,[]);assert.equal(missing.changed,true);
  assert.deepEqual(await invoke(9,3,missing,[],false,"recheck",4),saved);
  assert.equal((await read()).units,4);
  assert.equal(await query<number>("select cardinality(receipt_links) v from private.rubi_period_human_reviews where session_id='"+id(9)+"' and version=2"),2);
  await sql("begin");await revertChannel();await sql("commit");
  await sql("reset role;begin;"+readFileSync("supabase/rollback/rollback_"+migration,"utf8")+"commit;set role service_role");
  assert.equal(await query<boolean>("select has_function_privilege('service_role',oid,'EXECUTE') v from pg_proc where proname='rubi_period_human_review_v3'"),false);
  assert.deepEqual(await invoke(13,2,await invoke(13,2) as Review),conflict);
  assert.equal(await claims(),1);
  await sql("delete from public.events");
  assert.equal(await claims(),0);
 }finally{await db.close();}
});
