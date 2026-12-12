import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {selectPdvRepresentativeFrames,selectPdvSaleThumbnailFrame,summarizePdvTemporalObservation,LEGACY_PDV_GENERIC_SUMMARY} from "../src/pdv-legal/sale-evidence-presentation";

test("a venda apresenta exatamente o primeiro, o central e o último quadro, mesmo com muitos trechos",()=>{
 assert.deepEqual(selectPdvRepresentativeFrames([]),[]);
 assert.deepEqual(selectPdvRepresentativeFrames([1]),[1]);
 assert.deepEqual(selectPdvRepresentativeFrames([1,2]),[1,2]);
 assert.deepEqual(selectPdvRepresentativeFrames([1,2,3]),[1,2,3]);
 assert.deepEqual(selectPdvRepresentativeFrames(Array.from({length:64},(_,i)=>i)),[0,31,63]);
 assert.deepEqual(selectPdvRepresentativeFrames(Array.from({length:128},(_,i)=>i)),[0,63,127]);
});

test("card de venda fiscal mostra imagem intermediária sem alterar a galeria de detalhes",()=>{
 assert.equal(selectPdvSaleThumbnailFrame([],null),null);
 assert.equal(selectPdvSaleThumbnailFrame([],"preview"),"preview");
 assert.equal(selectPdvSaleThumbnailFrame(["início"]), "início");
 assert.equal(selectPdvSaleThumbnailFrame(["início","fim"]), "fim");
 assert.equal(selectPdvSaleThumbnailFrame(["início","meio","fim"]), "meio");
 assert.equal(selectPdvSaleThumbnailFrame([0,1,2,3,4]),2);
 const images=selectPdvRepresentativeFrames(Array.from({length:64},(_,i)=>i));
 assert.deepEqual(images,[0,31,63]);
 assert.equal(selectPdvSaleThumbnailFrame(images,999),31);
 const read=readFile(new URL("../src/pdv-legal/sale-visual-evidence.ts",import.meta.url),"utf8");
 return read.then(source=>{
  assert.match(source,/image:selectPdvSaleThumbnailFrame\(images,previews\[0\]\?\?null\)/);
  assert.match(source,/images:PdvSaleImage\[\]=gallery.length===3\?gallery:selectPdvRepresentativeFrames/);
  assert.match(source,/const gallery=complete==="ready"\?receiptGallery\(dedicated\):\[\]/);
 });
});

const uuid=(id:number)=>"00000000-0000-4000-8000-"+String(id).padStart(12,"0");
const observation={
 version:1,sessionActivity:"checkout" as const,
 tracks:[
  {trackId:"track-1",confidence:.45,probableClass:"packaged_item" as const,
   movements:[
    {movement:"presented" as const,evidenceIds:[uuid(1),uuid(2)],confidence:.38},
    {movement:"occluded" as const,evidenceIds:[uuid(2),uuid(3)],confidence:.32},
   ]},
  {trackId:"track-2",confidence:.5,probableClass:"packaged_item" as const,
   movements:[
    {movement:"presented" as const,evidenceIds:[uuid(4),uuid(5)],confidence:.45},
    {movement:"presented" as const,evidenceIds:[uuid(5),uuid(6)],confidence:.48},
   ]},
 ],
 uncertainties:["identity_ambiguous" as const,"incomplete_trajectory" as const],
};

test("gera relato útil com sequências e incerteza, sem reanalisar nem inventar produto",()=>{
 const result=summarizePdvTemporalObservation(observation);
 assert.ok(result);
 assert.ok(result.description.length<=500);
 assert.doesNotMatch(result.description,/…/,"narrative must never end with cut-off fragments");
 assert.match(result.description,/IA sugeriu/);
 assert.match(result.description,/embalagem/);
 assert.match(result.description,/apresentado no balcão/);
 assert.match(result.description,/encoberto/);
 assert.match(result.description,/mais de um momento/);
 assert.match(result.description,/trajetórias incompletas/);
 assert.match(result.description,/não confirma quais itens do cupom/);
 assert.equal(result.movements.length,2);
 assert.notEqual(result.description,LEGACY_PDV_GENERIC_SUMMARY);
});

test("relato menciona item parado visível no balcão sem inventar deslocamento",()=>{
 const stationary={version:1,sessionActivity:"checkout",
  tracks:[{trackId:"pack-1",confidence:.92,probableClass:"packaged_item",
   movements:[{movement:"on_counter",evidenceIds:[uuid(1),uuid(2)],confidence:.9}]}],
  uncertainties:[]};
 const summary=summarizePdvTemporalObservation(stationary);
 assert.ok(summary);
 assert.match(summary.description,/permaneceu visível sobre o balcão/);
 assert.deepEqual(summary.movements,["Produto possivelmente observado sobre o balcão"]);
 assert.doesNotMatch(summary.description,/foi aparentemente apresentado no balcão/);
});

test("não inventa movimento quando o modelo não registrou trajetórias",()=>{
 const result=summarizePdvTemporalObservation({version:1,sessionActivity:"uncertain",tracks:[],uncertainties:["insufficient_sequence"]});
 assert.ok(result);
 assert.equal(result.movements.length,0);
 assert.match(result.description,/não encontrou trajetórias/);
 assert.equal(summarizePdvTemporalObservation(null),null);
});

test("resumo persiste dentro do limite 500 em cenários com até 100 trajetórias",()=>{
 const tracks=Array.from({length:100},(_,i)=>({
  trackId:"track-"+i,confidence:.4,probableClass:"unknown",
  movements:Array.from({length:20},(_,j)=>({
   movement:j%2?"occluded":"presented",
   confidence:.35,
   evidenceIds:[uuid(100+j*2),uuid(101+j*2)],
  })),
 }));
 const result=summarizePdvTemporalObservation({
  version:1,sessionActivity:"uncertain",tracks,
  uncertainties:["occlusion","fast_motion","unidentified_object","identity_ambiguous","incomplete_trajectory","insufficient_sequence","camera_angle","lighting","other"],
 });
 assert.ok(result);
 assert.ok(result.description.length<=500);
 assert.ok(result.movements.length<=8);
});

test("tela PDV usa a mesma experiência de imagem/vídeo dos eventos comuns e download autorizado",async()=>{
 const read=(file:string)=>readFile(new URL("../"+file,import.meta.url),"utf8");
 const [page,media,evidence,snapshot,route]=await Promise.all([
  read("app/dashboard/events/pdv-sale/page.tsx"),
  read("app/dashboard/events/pdv-sale/sale-media.tsx"),
  read("src/pdv-legal/sale-visual-evidence.ts"),
  read("src/pdv-legal/sale-clip-analysis-snapshot.ts"),
  read("app/api/pdv/sale-clips/[clipId]/route.ts"),
 ]);
 assert.match(media,/from "\.\.\/\[eventId\]\/event-detail\.module\.css"/);
 assert.match(media,/<SpeedControlledVideo controls/);
 assert.match(media,/▶ Assistir vídeo/);
 assert.match(media,/Baixar vídeo/);
 assert.match(media,/downloadUrl/);
 assert.match(page,/<PdvSaleMedia images=\{images\} videos=\{videos\}/);
 assert.match(page,/O que a IA interpretou/);
 assert.match(page,/DashboardSectionTabs/);
 assert.match(page,/<h4>Movimentos identificados/);
 assert.match(page,/<h4>Explicação detalhada da IA<\/h4>/);
 assert.doesNotMatch(page,/<summary>Ver movimentos identificados/);
 assert.doesNotMatch(page,/<summary>Ver explicação detalhada da IA/);
 assert.match(evidence,/selectPdvRepresentativeFrames\(/);
 assert.match(evidence,/fallbackImages\.length\?fallbackImages:previews/);
 assert.match(evidence,/preferred\?\.status==="analyzed"\?preferred\.description:null/);
 assert.match(snapshot,/summarizePdvTemporalObservation\(visual\.analysis\.result\)/);
 assert.match(snapshot,/LEGACY_PDV_GENERIC_SUMMARY/);
 assert.match(snapshot,/OLD_PDV_NARRATIVE_PREFIX/);
 assert.match(route,/getAuthenticatedUser/);
 assert.match(route,/getCurrentOrganization/);
 assert.match(route,/pdv_legal_camera_bindings/);
 assert.match(route,/camera_entitlements/);
 assert.match(route,/searchParams\.get\("download"\)==="1"/);
 assert.match(route,/wantsDownload\?\{download:filename\}:undefined/);
});

test("miniatura PDV mantém a geometria independente de imagens, falhas e tamanho da análise",async()=>{
 const read=(file:string)=>readFile(new URL("../"+file,import.meta.url),"utf8");
 const [css,thumbnail,list]=await Promise.all([
  read("app/dashboard/events/events.module.css"),
  read("app/dashboard/events/pdv-sale-thumbnail.tsx"),
  read("app/dashboard/events/event-list.tsx"),
 ]);
 const rules=(selector:string)=>css.split(selector+" {").slice(1).map(rule=>rule.split("}")[0]!);
 const frame=rules('.card[data-source="pdv-legal"] > .thumbnail');
 assert.match(frame[0]!,/aspect-ratio:\s*4\s*\/\s*3/);
 assert.match(frame[0]!,/min-height:\s*0/);
 assert.match(frame[0]!,/max-height:\s*none/);
 assert.match(frame[0]!,/align-self:\s*center/);
 assert.match(rules('.card[data-source="pdv-legal"] > .thumbnail > img:not(.fallbackLogo)')[0]!,/position:\s*absolute/);
 assert.match(rules('.card[data-source="pdv-legal"] > .thumbnail > img:not(.fallbackLogo)')[0]!,/object-fit:\s*cover/);
 assert.match(rules(".pdvImageUnavailable")[0]!,/position:\s*absolute/);
 assert.match(rules(".pdvImageUnavailable")[0]!,/inset:\s*0/);
 assert.match(frame[1]!,/width:\s*min\(calc\(100% - 20px\), 320px\)/);
 assert.match(list,/data-source="pdv-legal" data-sale-state=\{presentation\.state\}>\s*<PdvSaleThumbnail/);
 assert.match(thumbnail,/return <div className=\{styles\.thumbnail\}>\s*\{src&&!failed\?/);
 assert.match(thumbnail,/onError=\{\(\)=>setFailed\(true\)\}/);
});

test("local receipts use the existing fiscal timeline, fixed page size and common footer",async()=>{
 const page=await readFile(new URL("../app/dashboard/events/page.tsx",import.meta.url),"utf8");
 assert.match(page,/const limit=20;/);
 assert.match(page,/loadModuleSalesPage\(/);
 assert.match(page,/const pdv:PdvMonitoringSnapshot=localConnected\?/);
 assert.match(page,/mergePdvTimelinePage\(result.rows,pdv.sales,/);
 assert.match(page,/paginationWindow\(page,/);
 assert.match(page,/pdvSales=\{pdvVisibleSales\}/);
 assert.doesNotMatch(page,/Exibindo até 50 vendas/);
 assert.doesNotMatch(page,/pdvSales=\{localSharedSales\}/);
});

test("local fiscal pages preserve exact totals, scope, stable ties and cursor continuity",async()=>{
 const {PGlite}=await import("@electric-sql/pglite");
 const db=new PGlite();
 const org=uuid(501),foreign=uuid(502),site=uuid(503),camera=uuid(504),module=uuid(505),otherModule=uuid(506),zone=uuid(507),otherCamera=uuid(508);
 const from="2026-12-01T00:00:00Z",to="2026-12-10T00:00:00Z",at="2026-12-09T10:00:00Z";
 try{
  await db.exec(`
   create role anon;create role authenticated;create role service_role;
   create table public.agent_pdv_modules(id uuid,organization_id uuid,site_id uuid,provider text,branch_code text,enabled boolean,activated_at timestamptz,sales_visible_from timestamptz);
   create table public.agent_pdv_receipts(module_id uuid,sale_id text,terminal_id text,revision bigint,receipt jsonb,sale_received_at timestamptz);
   create table public.agent_pdv_terminals(module_id uuid,terminal_id text,camera_id uuid,zone_id uuid);
   create table public.cameras(id uuid,organization_id uuid,site_id uuid);
   insert into public.cameras values ('${camera}','${org}','${site}'),('${otherCamera}','${foreign}','${site}');
   insert into public.agent_pdv_modules values ('${module}','${org}','${site}','syndata','1',true,'${from}','${from}'),('${otherModule}','${foreign}','${site}','syndata','1',true,'${from}','${from}');
   insert into public.agent_pdv_terminals values ('${module}','1','${camera}','${zone}'),('${module}','2','${camera}','${zone}'),('${otherModule}','1','${otherCamera}','${zone}');
   insert into public.agent_pdv_receipts select '${module}',n::text,case when n%2=0 then '1' else '2' end,1,
    jsonb_build_object('receivedAt','${at}','registeredUnits','1.000','isReversed',n=43,'cancelledUnits',case when n=42 then '1.000' else '0.000' end),'${at}'
    from generate_series(1,43) n;
   insert into public.agent_pdv_receipts values ('${otherModule}','foreign','1',1,'{}','${at}'),('${module}','before','1',1,'{}','2026-11-30T23:59:00Z');
  `);
  await db.exec(await readFile(new URL("../docs/operations/pdv-shared-timeline-pagination.sql",import.meta.url),"utf8"));
  type Page={total:number;rows:{row:{module_id:string;sale_id:string;terminal_id:string}}[]};
  const load=async(terminal="",fiscal="all",cursor:string|null=null,tenant=org)=>(await db.query<{page:Page|null}>("select public.agent_pdv_sales_page($1,$2::uuid[],$3,$4,$5,$6,20,$7,$8,$9) page",[tenant,[camera],from,to,terminal,fiscal,cursor?at:null,cursor?module:null,cursor])).rows[0]!.page;
  const first=await load();assert.equal(first?.total,43);assert.equal(first?.rows.length,21);
  const second=await load("","all",first!.rows[19]!.row.sale_id);assert.equal(second?.rows.length,21);assert.equal(second?.rows[0]?.row.sale_id,first?.rows[20]?.row.sale_id);
  const third=await load("","all",second!.rows[19]!.row.sale_id);assert.equal(third?.rows.length,3);
  assert.equal(new Set([...first!.rows.slice(0,20),...second!.rows.slice(0,20),...third!.rows].map(r=>r.row.sale_id)).size,43);
  assert.equal((await load("1"))?.total,21);assert.equal((await load("","cancelled"))?.total,1);
  assert.equal((await load("","reversed"))?.total,1);assert.equal((await load("","regular"))?.total,41);
  assert.equal((await load("","all",null,foreign))?.total,0);
  assert.equal(await load("","all","invalid"),null);
  assert.equal((await db.query<{ok:boolean}>("select has_function_privilege('anon','public.agent_pdv_sales_page(uuid,uuid[],timestamptz,timestamptz,text,text,integer,timestamptz,uuid,text)','execute') ok")).rows[0]?.ok,false);
  await db.exec(`
   create table public.pdv_sale_clips(organization_id uuid,local_module_id uuid,branch_code text,terminal_id text,sale_id text,camera_id uuid,zone_id uuid,part_index integer,part_count integer,status text,analysis_state text,expires_at timestamptz,analysis_probable_items integer,analysis_counter_visible_items integer,analysis_count_limited boolean);
   update public.agent_pdv_receipts set receipt=receipt||'{"hasPaymentRecord":true}'::jsonb where module_id='${module}';
   update public.agent_pdv_receipts set receipt=jsonb_set(receipt,'{registeredUnits}','"9.000"') where module_id='${module}' and sale_id='9';
   update public.agent_pdv_receipts set receipt=jsonb_set(receipt,'{registeredUnits}','"2.300"') where module_id='${module}' and sale_id='2';
   insert into public.pdv_sale_clips select '${org}',r.module_id,'1',r.terminal_id,r.sale_id,'${camera}','${zone}',0,
     case when r.sale_id='7' then 2 else 1 end,
     'ready',case when r.sale_id='6' then 'inconclusive' else 'analyzed' end,
     case when r.sale_id='5' then now()-interval '1 day' else now()+interval '1 day' end,
     case when r.sale_id='4' then 0 when r.sale_id='3' or r.sale_id='9' then 1 else 2 end,
     case when r.sale_id='9' then 6 else null end,true
   from public.agent_pdv_receipts r where r.module_id='${module}' and r.sale_id in ('2','3','4','5','6','7','8','9','43');
  `);
  await db.exec(await readFile(new URL("../docs/operations/pdv-shared-review-navigation.sql",import.meta.url),"utf8"));
  type ReviewPage={total:number;rows:{row:{sale_id:string};estimate:{possibleItems:number;limited:boolean}|null}[]};
  const reviewPage=async(review="difference",direction="older",cursor:string|null=null,tenant=org,limit=20)=>
    (await db.query<{page:ReviewPage|null}>("select public.agent_pdv_sales_page_v2($1,$2::uuid[],$3,$4,'','all',$5,$6,$7,$8,$9,$10) page",[tenant,[camera],from,to,limit,cursor?at:null,cursor?module:null,cursor,review,direction])).rows[0]!.page;
  const differences=await reviewPage();
  assert.equal(differences?.total,2);
  assert.deepEqual(differences?.rows.map(r=>[r.row.sale_id,r.estimate?.possibleItems]),[["9",6],["8",2]]);
  const {comparePdvSaleItems}=await import("../src/pdv-legal/sale-visual-comparison");
  const comparison=comparePdvSaleItems({registeredUnits:9,cancelledUnits:0,possibleItems:6,limited:true,videoReady:true,hasPaymentRecord:true});
  assert.equal(comparison.status,"possible_difference");
  assert.match(comparison.title,/Possível inconsistência/);
  assert.match(comparison.summary,/não indica perda/);
  assert.equal((await reviewPage("difference","older","9",org,1))?.rows[0]?.row.sale_id,"8");
  assert.equal((await reviewPage("all","older","9",org,1))?.rows[0]?.row.sale_id,"8");
  assert.equal((await reviewPage("all","newer","8",org,1))?.rows[0]?.row.sale_id,"9");
  assert.equal((await reviewPage("difference","older",null,foreign))?.total,0);
  assert.equal(await reviewPage("all","older","unknown"),null);
  assert.equal((await db.query<{ok:boolean}>("select has_function_privilege('authenticated','public.agent_pdv_sales_page_v2(uuid,uuid[],timestamptz,timestamptz,text,text,integer,timestamptz,uuid,text,text,text)','execute') ok")).rows[0]?.ok,false);

 }finally{await db.close();}
});

test("both receipt sources share difference cards, server filter and sale navigation",async()=>{
 const read=(file:string)=>readFile(new URL("../"+file,import.meta.url),"utf8");
 const [evidence,list,detail]=await Promise.all([read("src/pdv-legal/sale-visual-evidence.ts"),read("app/dashboard/events/page.tsx"),read("app/dashboard/events/pdv-sale/page.tsx")]);
 assert.doesNotMatch(evidence,/title:"Contagem visual limitada"/);
 assert.match(evidence,/parts.some\(p=>p.analysis_state!=="analyzed"\)/);
 assert.match(list,/requestedPdvServerReview&&\(legacyPdv.connected\|\|localConnected\)/);
 assert.match(detail,/loadAdjacentPdvSales\(\{organizationId:org.id,current:sale\}\)/);
 assert.doesNotMatch(detail,/sale.localReceipt\?Promise.resolve\(\{previous:null,next:null\}\)/);
});

test("compact crowded attended description keeps categories, actions and partial appearance rather than vague movements",()=>{
 const kinds=["packaged_item","bottle_or_can","produce","unknown","other_merchandise"];
 const result=summarizePdvTemporalObservation({version:1,sessionActivity:"checkout",
  tracks:kinds.map((probableClass,i)=>({trackId:"t"+i,confidence:.9,probableClass,movements:["presented","on_counter","bagged","occluded"].map((movement,j)=>({movement,confidence:.8,evidenceIds:[uuid(i*10+j+1),uuid(i*10+j+2)]}))})),
  uncertainties:["identity_ambiguous","incomplete_trajectory"],possibleProductSnapshots:[{evidenceId:uuid(1),possibleItems:1,confidence:.85}],
  excludedObjects:["phone","payment_card","keys","wallet","payment_terminal","receipt","personal_object"].map(kind=>({kind,evidenceId:uuid(1),confidence:.9}))});
 assert.ok(result);assert.ok(result.description.length<=500);
 assert.match(result.description,/mercadoria de outro tipo/);assert.match(result.description,/1 possível produto visível/);
 assert.doesNotMatch(result.description,/movimentos incertos\.|1 possível produto visíveis/);
});
