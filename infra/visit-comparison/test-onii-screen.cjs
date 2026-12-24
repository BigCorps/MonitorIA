// Synthetic fixtures only. Starts PostgreSQL in memory without a network or a service key.
// Run from the repository with node path/to/test-onii-screen.cjs [path/to/onii-screen.sql]
'use strict';
const {PGlite}=require('@electric-sql/pglite'), fs=require('fs'), assert=require('node:assert/strict');
const path=require('node:path');
const sql=fs.readFileSync(process.argv[2] ?? path.join(__dirname,'onii-screen.sql'),'utf8');
const db=new PGlite();
let checks=0;
function eq(actual,expected,caseName) {
  assert.equal(actual,expected,caseName);
  checks++;
}
const day='2026-01-01', start=day+'T03:00:00Z', end='2026-01-02T03:00:00Z';
const key=n=>'00000000-0000-4000-8000-'+n.toString().padStart(12,'0');
const ids=['ORG','SITE','MODULE','GERAL','CAIXA','GERAL_AGENT','CAIXA_AGENT','GERAL_PROFILE','CAIXA_PROFILE'];
const [org,site,mod,g,c,ga,ca,gp,cp]=ids.map((x,i)=>key(i+1)), zg=key(10);
const params={...Object.fromEntries(ids.map((x,i)=>[x,key(i+1)])),BRANCH:'demo',TERMINAL:'01',LOCAL_DATE:day,ACTIVATED_AT:start,CAIXA_FROM:start,CAIXA_UNTIL:end};
const build=params=>sql.replace(/__([A-Z_]+)__/g,(_,k)=>{
  if(!Object.hasOwn(params,k)) throw Error('Unrecognized fixture parameter '+k);
  return params[k];
});
const run=async(p={})=>(await db.query(build({...params,...p}))).rows;
(async()=>{
await db.exec(`
create table agent_pdv_modules(id uuid,organization_id uuid,site_id uuid,agent_id uuid,provider text,branch_code text,enabled bool,paused bool,activated_at timestamptz,sales_visible_from timestamptz, config jsonb);
insert into agent_pdv_modules values('${mod}','${org}','${site}','${ca}','onii','demo',true,false,'${start}','${start}','{"kind":"onii_daily_file_v1"}');
create table agent_pdv_terminals(module_id uuid,terminal_id text,camera_id uuid,zone_id uuid);
insert into agent_pdv_terminals values('${mod}','01','${c}','${zg}');
create table camera_zones(organization_id uuid,id uuid,camera_profile_id uuid,zone_type text);
insert into camera_zones values('${org}','${zg}','${cp}','service');
create table cameras(id uuid,organization_id uuid,site_id uuid,pairing_status text);
create table camera_profiles(camera_id uuid,organization_id uuid,id uuid,is_active bool);
create table agent_cameras(camera_id uuid,agent_id uuid,enabled bool);
create table agents(id uuid,organization_id uuid,site_id uuid,status text);
create table event_ingestions(id uuid,camera_id uuid,started_at timestamptz,ended_at timestamptz,status text,source_agent_id uuid,analysis_job_id uuid,ordinary_result jsonb,organization_id uuid,created_at timestamptz);
create table events(analysis_job_id uuid,organization_id uuid,site_id uuid,camera_id uuid,profile_id uuid,deleted_at timestamptz);
create table onii_daily_facts(module_id uuid,local_date date,sale_id text,fact jsonb);
create table agent_pdv_receipts(module_id uuid,sale_id text,terminal_id text,sale_received_at timestamptz,receipt jsonb);
create table pdv_sale_clips(analysis_counter_visible_items int,analysis_probable_items int,part_count int,part_index int,agent_id uuid,zone_id uuid,analysis_zone_id uuid,branch_code text,terminal_id text,status text,analysis_state text,visual_submitted bool,analysis_count_limited bool,analysis_uncertain_tracks int,error_code text,requested_start_at timestamptz,requested_end_at timestamptz,expires_at timestamptz,actual_duration_seconds numeric,organization_id uuid,local_module_id uuid,camera_id uuid,sale_id text);
`);
for(const [i,[cam,agent,p]] of [[g,ga,gp],[c,ca,cp]].entries())await db.exec(`
insert into cameras values('${cam}','${org}','${site}','paired');
insert into camera_profiles values('${cam}','${org}','${p}',true);
insert into agent_cameras values('${cam}','${agent}',true);
insert into agents values('${agent}','${org}','${site}','online');
insert into event_ingestions values('${key(i+30)}','${cam}','2026-01-01T10:00:00Z','2026-01-01T10:03:00Z','completed','${agent}','${key(i+40)}','{"metrics":{"coverage":{"gaps":[]}}}','${org}','2026-01-01T10:04:00Z');
insert into events values('${key(i+40)}','${org}','${site}','${cam}','${p}',null);
`);
eq((await run())[0].relatorio,'aguardando_arquivo');
eq((await run())[0].quantidade_comercial,null);
eq((await run({BRANCH:'bad'}))[0].relatorio,'escopo_invalido');
await db.exec(`
insert into onii_daily_facts values('${mod}','${day}','a','{"sourceSaleId":"a","sourceTransactionAt":"2026-01-01T10:02:10Z","status":"Sucesso","paidQuantityMilli":"3000","attemptedQuantityMilli":"3000","items":[{"sku":"0001","quantityMilli":"1000","occurrences":2},{"sku":"1","quantityMilli":"1000","occurrences":1}]}');
insert into agent_pdv_receipts values('${mod}','a','01','2026-01-01T10:02:10Z','{"source":"onii","branchCode":"demo","terminalId":"01","saleId":"a","hasPaymentRecord":true,"isReversed":false,"registeredUnits":"3.000"}');
insert into pdv_sale_clips values(1,2,1,0,'${ca}','${zg}','${zg}','demo','01','ready','analyzed',true,false,0,null,'2026-01-01T10:00:00Z','2026-01-01T10:02:20Z',now()+interval '1 hour',140,'${org}','${mod}','${c}','a');
`);
const [x]=await run();
eq(+x.quantidade_comercial,3);eq(+x.linhas_com_repeticoes,3);eq(+x.codigos_distintos,2);
eq(x.bancada_visiveis,1);eq(x.bancada_estimativa,2);
eq((await run({CAIXA_FROM:''}))[0].bancada_visiveis,null);
eq((await run({ACTIVATED_AT:'2026-01-01T10:01:01Z'}))[0].triagem,'corte_parcial');
async function check(q,field,value,idx=0){
  await db.exec('begin');
  try {
    await db.exec(q);
    const rows=await run();
    eq(rows[idx][field],value,q);
  } finally {
    await db.exec('rollback');
  }
}
await check("update pdv_sale_clips set analysis_count_limited=true","bancada_visiveis",null);
await check("update pdv_sale_clips set actual_duration_seconds=1","bancada_visiveis",null);
await check("update agent_pdv_receipts set sale_id='other'","triagem","recibo_nao_verificado");
await check("update onii_daily_facts set fact=jsonb_set(fact,'{sourceTransactionAt}',to_jsonb('2026-01-01T10:03:00Z'::text))","triagem","sem_coincidencia_inconclusivo");
await check("update onii_daily_facts set fact=jsonb_set(fact,'{status}',to_jsonb('Cancelada'::text))","quantidade_comercial",null);
await check("update onii_daily_facts set fact=jsonb_set(fact,'{status}',to_jsonb('Pendente'::text))","triagem","situacao_indefinida");
await check("insert into onii_daily_facts select module_id,local_date,'b',fact||'{\"sourceSaleId\":\"b\",\"status\":\"Recusada\"}'::jsonb from onii_daily_facts","triagem","varias_transacoes");
await check("delete from event_ingestions where camera_id='"+c+"'","triagem","coincidencia_so_geral");
await check("insert into event_ingestions select '"+key(50)+"',camera_id,started_at,ended_at,status,source_agent_id,analysis_job_id,ordinary_result,organization_id,created_at from event_ingestions where camera_id='"+g+"'","triagem","sobreposicao_ambigua");
await check("update event_ingestions set status='failed'","triagem","fonte_incompleta");
await check("update event_ingestions set ended_at='2026-01-01T10:02:00Z' where camera_id='"+c+"'","triagem","coincidencia_so_geral");
await check("update event_ingestions set started_at='2026-01-01T10:03:00Z',ended_at='2026-01-01T10:03:40Z' where camera_id='"+c+"'","triagem","apenas_caixa",1);
await check("insert into onii_daily_facts select module_id,local_date,'b',fact||'{\"sourceSaleId\":\"b\",\"status\":\"Recusada\",\"sourceTransactionAt\":\"2026-01-01T10:00:06Z\"}'::jsonb from onii_daily_facts;update event_ingestions set started_at='2026-01-01T10:00:10Z' where camera_id='"+g+"'","bancada_visiveis",null);
await check("update onii_daily_facts set fact=jsonb_set(fact,'{paidQuantityMilli}',to_jsonb('1000'::text))","triagem","recibo_nao_verificado");
await check("update agent_pdv_receipts set receipt=jsonb_set(receipt,'{registeredUnits}',to_jsonb('4.000'::text))","quantidade_comercial",null);
await check("update onii_daily_facts set fact=jsonb_set(fact,'{items,0,occurrences}',to_jsonb(0::int))","quantidade_comercial",null);
await check("update agent_pdv_modules set paused=true","relatorio","escopo_invalido");
await check("update event_ingestions set started_at='2026-01-01T02:59:00Z',created_at='2026-01-01T02:59:00Z' where camera_id='"+c+"'","triagem","corte_parcial");
await check("update event_ingestions set source_agent_id='"+key(99)+"'","triagem","fonte_incompleta");
await check("update pdv_sale_clips set analysis_zone_id='"+key(99)+"'","bancada_visiveis",null);
await check("update agent_pdv_receipts set terminal_id='x'","quantidade_comercial",null);
await check("update onii_daily_facts set fact=jsonb_set(fact,'{status}',to_jsonb('Validar'::text))","triagem","situacao_indefinida");
const gap="update event_ingestions set ended_at='2026-01-01T10:01:30Z' where camera_id='"+g+"'"
  +"; insert into event_ingestions select '"+key(51)+"',camera_id,'2026-01-01T10:02:30Z','2026-01-01T10:02:58Z',status,source_agent_id,analysis_job_id,ordinary_result,organization_id,created_at from event_ingestions where camera_id='"+g+"'";
await check(gap,"triagem","sobreposicao_ambigua");
await check(gap,"quantidade_comercial",null);
await db.exec("BEGIN;"+gap);
const [windowOnly]=await run();
eq(+windowOnly.registros_no_horario,1);
eq(+windowOnly.registros_fora_dos_trechos_geral,1);
eq(+windowOnly.sucessos_no_horario,1);
eq(+windowOnly.qtd_comercial_no_horario_sem_atribuicao,3);
eq(windowOnly.transacoes_candidatas,null);
await db.exec("ROLLBACK");
await check("delete from agent_pdv_receipts","qtd_comercial_no_horario_sem_atribuicao",null);
await check("update event_ingestions set status='failed'","registros_no_horario",null);
await check("delete from onii_daily_facts","registros_no_horario",null);
eq(windowOnly.trechos_com_registros.length,1);
const slice=windowOnly.trechos_com_registros[0];
eq(slice.geral,false);
eq(slice.caixa,true);
eq(slice.inicio,"07:01:30.000000");
eq(slice.fim_exclusivo,"07:02:30.000000");
eq(slice.sem_formato,1);
eq(slice.tef,null);
eq(slice.ecommerce,null);
eq(slice.recibos_tef,null);
eq(slice.recibos_ecommerce,null);
eq(slice.recibos_sem_formato,1);
eq(slice.qtd_comercial,"3.000");
await check("update event_ingestions set status='failed'","trechos_com_registros",null);
await check("delete from onii_daily_facts","trechos_com_registros",null);
await check(`update onii_daily_facts set fact=fact||'{"status":"Cancelada"}'::jsonb`,"triagem","tentativa_interrompida");
// Distinguish boundary clicks and never bridge 3-second gaps. One outcome per record.
await db.exec("begin;"+gap);
await db.exec(`
  alter table onii_daily_facts add column review_channel text;
  update onii_daily_facts set review_channel='ecommerce';
  insert into onii_daily_facts select module_id,local_date,v.id,
    fact||jsonb_build_object('sourceSaleId',v.id,'status',v.st,'sourceTransactionAt',v.at_time),'tef'
  from onii_daily_facts cross join (values
    ('b','Recusada','2026-01-01T10:01:29.999Z'),
    ('c','Pendente','2026-01-01T10:01:30Z'),
    ('d','expired','2026-01-01T10:02:30Z'),
    ('e','Cancelada','2026-01-01T10:02:30Z'),
    ('f','Validar','2026-01-01T10:02:30Z'),
    ('g','Pendente','2026-01-01T10:03:01Z')
  ) v(id,st,at_time);
  insert into event_ingestions select '${key(59)}',camera_id,'2026-01-01T10:03:03Z','2026-01-01T10:04:00Z',
    status,source_agent_id,analysis_job_id,ordinary_result,organization_id,created_at from event_ingestions where camera_id='${c}';
`);
eq((await run())[0].trechos_com_registros[1].sem_formato,2);
await db.exec(`update agent_pdv_modules set config=config||'{"oniiVisitReview":{"enabled":true,"version":1}}'`);
const [multi,next]=await run();
eq(multi.registros_no_horario,6);
eq(multi.registros_fora_dos_trechos_geral,2);
eq(multi.transacoes_candidatas,null);
eq(multi.trechos_com_registros.length,3);
const [first,middle,last]=multi.trechos_com_registros;
eq(first.recusadas,1);
eq(first.qtd_comercial,null);
eq(middle.pendentes,1);
eq(middle.sucessos,1);
eq(middle.ecommerce,1);
eq(middle.tef,1);
eq(middle.recibos_tef,0);
eq(middle.recibos_ecommerce,1);
eq(middle.recibos_sem_formato,0);
eq(first.recibos_tef,null);
await db.exec("update onii_daily_facts set review_channel=case when review_channel='tef' then 'ecommerce' else 'tef' end");
const swapped=(await run())[0].trechos_com_registros[1];
eq(swapped.tef,1);
eq(swapped.ecommerce,1);
eq(swapped.recibos_tef,1);
eq(swapped.recibos_ecommerce,0);
eq(last.expiradas,1);
eq(last.canceladas,1);
eq(last.outras,1);
eq(last.geral,true);
eq(next.trechos_com_registros,null);
await db.exec("rollback");
await db.exec(`begin; insert into event_ingestions select '${key(67)}',camera_id,started_at,ended_at,status,source_agent_id,
 analysis_job_id,ordinary_result,organization_id,created_at from event_ingestions where camera_id='${g}'`);
const [same]=await run();
eq(same.trechos_com_registros[0].registros,1);
eq(same.trechos_com_registros[0].qtd_comercial,"3.000");
eq(same.triagem,"sobreposicao_ambigua");
eq(same.bancada_visiveis,null);
await db.exec("rollback");
eq(same.trechos_com_registros[0].geral,true);
assert.equal(checks,86);
console.log('PASS',checks,'checks (in-memory PGlite)');
})().catch(e=>{console.error(e.message);process.exitCode=1;}).finally(()=>db.close());
