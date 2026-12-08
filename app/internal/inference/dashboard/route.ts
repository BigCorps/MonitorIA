import { createAdminClient } from "@/src/lib/supabase/admin";
import { z } from "zod";
import { packetSchema } from "@/src/vision/inference-luna-handoff";
import { temporalSchema } from "@/src/vision/inference-temporal";
import { AnalyzedEventSchema } from "@/src/contracts/analyzed-event";
import { projectPilot } from "@/src/vision/inference-pilot-projection.mjs";
import { interpretPilot } from "@/src/vision/inference-pilot-interpreter.mjs";
import { randomBytes } from "node:crypto";
import { isolatedInferencePreview, HOMOLOG_DATABASE } from "@/src/inference-homolog/preview";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const path = "/internal/inference/dashboard";
const cookie = "__Secure-monitoria-pilot-operator";
const format = /^[A-Za-z0-9_-]{43}$/;
const headers = {"Content-Type":"text/html; charset=utf-8","Cache-Control":"private, no-store","Referrer-Policy":"same-origin","X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY","X-Robots-Tag":"noindex, nofollow","Content-Security-Policy":"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"};
const escapes: Record<string,string> = {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"};
const esc = (v:unknown) => String(v??"—").replace(/[&<>"']/g,c=>escapes[c]??c);
const dt = (v:unknown) => typeof v==="string" && Number.isFinite(Date.parse(v)) ? new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Sao_Paulo",dateStyle:"short",timeStyle:"medium"}).format(new Date(v)) : "—";
const names:Record<string,string> = {observed:"Com observações",inconclusive:"Inconclusivo",deadline:"Prazo excedido",processing:"Em processamento",queued:"Na fila",person_present:"Presença de pessoa",vehicle_present:"Presença de veículo",other:"Objeto detectado",capture_gap:"Lacuna na captura",overload:"Limite de cobertura",static_or_repeated_frame:"Quadros estáticos ou repetidos",reconnect:"Reconexão",person:"Pessoa",car:"Carro",truck:"Caminhão",chair:"Cadeira",keyboard:"Teclado",laptop:"Notebook",dining_table:"Mesa",suitcase:"Mala",umbrella:"Guarda-chuva",tv:"TV"};
const label=(v:unknown)=>esc(names[String(v)]??v);
function page(body:string,refresh=false,status=200,extra:Record<string,string>={}) {
return new Response('<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MonitorIA · Homologação</title>'+(refresh?'<meta http-equiv="refresh" content="20">':'')+'<style>*{box-sizing:border-box}body{margin:0;background:#f5f8f7;color:#17362e;font:15px system-ui,sans-serif}main{max-width:1120px;margin:auto;padding:28px 18px}header{border-bottom:1px solid #d3e1dc;margin-bottom:24px;padding-bottom:18px}h1{margin:8px 0;font-size:26px}h2{font-size:18px;margin:0 0 12px}p{line-height:1.5;margin:8px 0}small,.muted{color:#52665d}.brand{font-weight:800;color:#087e71;letter-spacing:.04em}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:20px 0}.card,article{background:white;border:1px solid #d9e5df;border-radius:12px;padding:18px;margin-bottom:12px}.num{font-size:30px;font-weight:750;color:#086b5e}.good{color:#087e71}.warn{color:#936012}.pill{display:inline-block;background:#e6f2ee;padding:4px 9px;border-radius:8px;font-weight:600}details{margin-top:12px}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#eff4f1;padding:12px;border-radius:8px;font-size:12px}a{color:#087e71}button,input{font:inherit;padding:12px;border:1px solid #a7bfb5;border-radius:8px}button{background:#087e71;color:white;cursor:pointer}input{width:min(100%,460px)}.gallery{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px}.gallery figure{margin:0}.gallery img{width:100%;aspect-ratio:16/9;object-fit:contain;background:#eaf1ed;border-radius:8px}.gallery figcaption{font-size:12px;color:#52665d}.facts{padding-left:20px}.facts li{margin:5px 0}nav{display:flex;flex-wrap:wrap;gap:14px;align-items:center} .login{max-width:540px;margin:40px auto}</style></head><body><main><header><div class="brand">MonitorIA · Inference</div><h1>Homologação ConviteIA</h1><p class="muted">Ambiente experimental · duas câmeras · resultados locais, ainda não homologados</p></header>'+body+'</main></body></html>',{status,headers:{...headers,...extra}});
}
function login(message="",status=200,clear=false) {
const nonce=randomBytes(18).toString("base64");
const extra:Record<string,string>={"Content-Security-Policy":headers["Content-Security-Policy"]+"; script-src 'nonce-"+nonce+"'; connect-src 'self'"};
if(clear)extra["Set-Cookie"]=cookie+"=; Path="+path+"; Secure; HttpOnly; SameSite=Strict; Max-Age=0";
return page('<section class="card login"><h2>Acesso privado ao piloto</h2><p>Informe a chave temporária de acompanhamento. Não é a senha da sua conta MonitorIA.</p><p id="status" class="warn" role="status">'+esc(message)+'</p><form id="login" method="post" action="'+path+'"><input type="password" name="key" required autocomplete="off" aria-label="Chave de acompanhamento" maxlength="43"><p><button type="submit">Acessar painel</button></p></form><noscript>Ative JavaScript para acessar com segurança.</noscript><script nonce="'+nonce+'">const f=document.getElementById("login"),m=document.getElementById("status"),b=f.querySelector("button");f.addEventListener("submit",async(e)=>{e.preventDefault();b.disabled=true;m.textContent="Verificando acesso…";try{const r=await fetch(location.pathname,{method:"POST",mode:"same-origin",credentials:"same-origin",headers:{"Content-Type":"application/json","X-MonitorIA-Pilot-Login":"1"},body:JSON.stringify({key:f.elements.key.value.trim()})});if(r.ok){f.reset();location.replace(location.pathname);return;}const j=await r.json();m.textContent=j.message||"Não foi possível acessar.";}catch{m.textContent="Falha de comunicação. Verifique a conexão e tente novamente.";}finally{b.disabled=false;}});</script></section>',false,status,extra);
}
async function snapshot(key:string) {
return fetch(HOMOLOG_DATABASE+"/functions/v1/inference-pilot-dashboard",{method:"GET",headers:{"x-inference-operator":key},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(10000)});
}
const temporalProjection = z.object({temporal:temporalSchema,facts:packetSchema.shape.context.shape.facts});
type Fact={ruleCode?:string;type?:string;observedClass?:string;confidence?:number;windowsWithSupport?:number};
type Item={lunaReview?:{state:string;usage?:unknown;pricing?:unknown;result?:unknown;latencyMs?:number;mode:string};temporal?:z.infer<typeof temporalSchema>;ingestion_id:string;reference_frames?:{label:string;capturedAt:string}[];calibration?:string[];camera:string;started_at:string;ended_at:string;first_published_at:string|null;admitted_at:string;test_status:string;selected_frames:string|null;coverage?:{gaps?:string[]};facts?:Fact[];people_peak?:number|null;vehicles_peak?:number|null};
type Snapshot={checkedAt:string;totals:Record<string,number>;frames:number;items:Item[];telemetry?:{receivedAt:string;modelUsage?:{externalCalls?:number};resources?:{memoryAvailableBytes?:number;diskFreeBytes?:number}}};
function dashboard(data:Snapshot,live:boolean) {
const totals=data.totals??{}, total=Object.values(totals).reduce((a,b)=>a+b,0);
const metric=(name:string,n:unknown)=>'<div class="card"><small>'+esc(name)+'</small><div class="num">'+esc(n)+'</div></div>';
const evaluated=data.items.map(i=>{const projection=projectPilot(i);const parsed=AnalyzedEventSchema.safeParse(projection.event);return {i,projection,event:parsed.success?parsed.data:null};});
const recent=evaluated.filter(({i})=>Date.parse(i.started_at)>=Date.parse(data.checkedAt)-30*60000);
const valid=recent.filter(x=>x.event!==null).length;
const observed=recent.filter(x=>x.i.test_status==='observed').length;
const candidates=recent.filter(x=>x.event&&x.projection.quality.status==='candidate').length;
const qualityLabels:Record<string,string>={analysis_not_complete:'Análise não concluída',insufficient_supported_facts:'Poucas observações sustentadas',temporal_evidence_missing:'Evidência temporal ausente',coverage_incomplete:'Cobertura incompleta',calibration_pending:'Calibração pendente',person_roles_and_specific_actions_unverified:'Papéis e ações específicas não verificados',track_count_not_unique_people:'Trajetórias não equivalem a pessoas únicas',vehicle_identity_unverified:'Identidade de veículos não verificada',clothing_estimates_unverified:'Cores estimadas, não verificadas',same_recording_validation_pending:'Comparação com a mesma gravação pendente'};
const reviews=recent.filter(x=>x.i.lunaReview).length;
const reviewed=recent.filter(x=>x.i.lunaReview?.state==="completed").length;
const list=evaluated.map(({i,projection,event})=>{
const duration=i.first_published_at?Math.round((Date.parse(i.first_published_at)-Date.parse(i.admitted_at))/1000):null;
const interpretation=interpretPilot(i);
const tentative=interpretation.uncertain;
const strong=(i.facts??[]).filter(f=>!tentative.includes(f));
const gallery=(i.reference_frames??[]).filter(f=>["start","peak","end"].includes(f.label)).map(f=>{const url=path+"?media="+encodeURIComponent(i.ingestion_id)+"&frame="+encodeURIComponent(f.label);return '<figure><a href="'+esc(url)+'" target="_blank" rel="noopener"><img loading="lazy" src="'+esc(url)+'" alt="Quadro de referência"></a><figcaption>'+({start:"Início",peak:"Pico",end:"Fim"}[f.label as "start"|"peak"|"end"]??"Quadro")+' · '+dt(f.capturedAt)+'</figcaption></figure>';}).join("");
const facts=strong.map(f=>'<li>'+label(f.type)+' · '+label(f.observedClass)+' · confiança '+esc(typeof f.confidence==="number"?(f.confidence*100).toFixed(1)+"%":"—")+' · '+esc(f.windowsWithSupport??"—")+' janelas</li>').join("");
return '<article><h2>'+esc(event?.headline??"Projeção pendente de validação")+'</h2><p class="muted">'+esc(i.camera)+'</p><span class="pill">'+label(i.test_status)+'</span><p>'+dt(i.started_at)+' até '+dt(i.ended_at)+'</p><p>Quadros: <b>'+esc(i.selected_frames)+'</b> · Pico estimado de pessoas: <b>'+esc(i.people_peak)+'</b> · Pico estimado de veículos: <b>'+esc(i.vehicles_peak)+'</b></p><p>Publicação: '+dt(i.first_published_at)+' · Ingestão à publicação: '+esc(duration===null?"—":duration+" s")+'</p><p class="warn">Cobertura: '+((i.coverage?.gaps??[]).map(label).join(", ")||"Não informada")+'</p><h3>Interpretação local</h3><p>'+esc(event?.summary??"Não foi possível validar a descrição no contrato 1.5. Consulte a evidência original.")+'</p>'+'<p class="'+(event&&projection.quality.status==='candidate'?'good':'warn')+'">'+esc(!event?'JSON 1.5 inválido':projection.quality.status==='candidate'?'Candidato local simples · não validado':projection.quality.status==='not_complete'?'Análise incompleta':'Revisão necessária')+'</p><p class="muted">'+esc(projection.quality.reasons.map(r=>qualityLabels[r]??r).join(' · '))+'</p>'+(i.lunaReview?'<details open><summary>Complemento Luna · '+esc(i.lunaReview.state)+'</summary><p class="muted">Referências do mesmo intervalo, não os quadros exatos do Inference. Revisão obrigatória.</p><pre>'+esc(JSON.stringify(i.lunaReview,null,2))+'</pre></details>':'')+(facts?'<ul class="facts">'+facts+'</ul>':'<p class="muted">Sem observação com suporte suficiente.</p>')+(tentative.length?'<details><summary>Detecções incertas ('+tentative.length+')</summary><ul class="facts">'+tentative.map(f=>'<li>'+label(f.observedClass)+' · '+esc(typeof f.confidence==="number"?(f.confidence*100).toFixed(1)+"%":"—")+' · '+esc(f.windowsWithSupport??"—")+' janelas</li>').join("")+'</ul></details>':'')+'<h3>Imagens de referência do Agent</h3>'+(gallery?'<div class="gallery">'+gallery+'</div>':'<p class="muted">Sem imagens disponíveis.</p>')+'<p class="muted">As imagens são do mesmo intervalo, mas não necessariamente os quadros exatos analisados. Vídeo ainda não disponível no piloto.</p>'+'<details><summary>JSON 1.5 projetado (experimental)</summary><pre>'+esc(JSON.stringify({event,quality:projection.quality},null,2))+'</pre></details><details><summary>JSON original e evidências</summary><pre>'+esc(JSON.stringify({...i,interpretation},null,2))+'</pre></details></article>';
}).join("");
return page('<nav><a href="'+path+'">Atualizar</a><a href="'+path+(live?'?auto=0':'')+'">'+(live?'Pausar atualização automática':'Ativar atualização automática')+'</a><small>Atualizado: '+dt(data.checkedAt)+'</small></nav><div class="grid">'+metric("Recebidos",total)+metric("Com observações",totals.observed??0)+metric("Inconclusivos",totals.inconclusive??0)+metric("Prazo excedido",totals.deadline??0)+metric("Pendentes",(totals.queued??0)+(totals.processing??0))+metric("Quadros selecionados",data.frames)+metric("Chamadas externas reportadas",data.telemetry?.modelUsage?.externalCalls??"—")+'</div><section class="card"><h2>Qualidade e potencial de substituição · últimos 30 minutos</h2><p class="muted">Complemento Luna: '+(process.env.MONITORIA_INFERENCE_SHARED_REFERENCE_LUNA==="1"&&process.env.MONITORIA_INFERENCE_LUNA_ENABLED==="1"&&process.env.OPENAI_API_KEY?"habilitado no servidor (sujeito à autorização da estação)":"desativado — configuração pendente")+'</p><div class="grid">'+metric('Acontecimentos recentes',recent.length)+metric('Com observações',observed)+metric('Estrutura 1.5 válida',valid)+metric('Candidatos locais simples',candidates)+metric('Revisão ou incompletos',recent.length-candidates)+metric('Tentativas Luna',reviews)+metric('Complementos concluídos',reviewed)+'</div><p class="muted">Candidatos não significam economia validada. Todas as projeções ainda exigem comparação com evidências da mesma gravação. O complemento experimental usa somente referências autorizadas; sem chave e habilitação, não há envio.</p></section><p class="muted">Mostrando até 100 capturas recentes. A contagem e a confiança são estimativas do detector; lacunas não significam ausência de pessoas. Imagens de referência disponíveis; vídeos ainda não publicados.</p>'+list,live);
}
export async function GET(request:Request) {
if(!isolatedInferencePreview())return new Response(null,{status:404});
const token=request.headers.get("cookie")?.split(";").map(v=>v.trim()).find(v=>v.startsWith(cookie+"="))?.slice(cookie.length+1)??"";
const params=new URL(request.url).searchParams;
if(params.has("media")){
const deny=(status:number)=>new Response(null,{status,headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
if(!format.test(token))return deny(401);
const id=params.get("media")??"",frame=params.get("frame")??"";
if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)||!["start","peak","end"].includes(frame))return deny(400);
try{const media=await fetch(HOMOLOG_DATABASE+"/functions/v1/inference-pilot-dashboard?"+new URLSearchParams({media:id,frame}),{headers:{"x-inference-operator":token},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(15000)});
if(!media.ok)return deny(media.status);
if(!media.headers.get("content-type")?.startsWith("image/jpeg"))return deny(502);
return new Response(media.body,{headers:{"Content-Type":"image/jpeg","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin"}});
}catch{return deny(503);}
}
if(!format.test(token))return login();
try {
const r=await snapshot(token);
if(r.status===401||r.status===403)return login("Acesso inválido ou expirado.",401,true);
if(!r.ok)return page("<p>Dados temporariamente indisponíveis. <a href='"+path+"'>Atualizar</a></p>",false,503);
const data=await r.json() as Snapshot;
if(!Array.isArray(data.items))throw Error("snapshot");
if (process.env.MONITORIA_INFERENCE_TEMPORAL_WIRE === "1") {
  const ids=[...new Set(data.items.map(item=>item.ingestion_id).filter(id=>z.string().uuid().safeParse(id).success))].slice(0,100);
  if(ids.length){
    const response=await createAdminClient().rpc("inference_homolog_temporal_read",{p_ingestions:ids});
    if(response.error)console.error("temporal_projection_unavailable");
    else data.items=data.items.map(item=>{
      const parsed=temporalProjection.safeParse(response.data?.[item.ingestion_id]);
      if(!parsed.success)return item;
      const {temporal,facts}=parsed.data;
      return {...item,temporal,facts:facts.map(f=>({...f,ruleCode:f.ruleCode??undefined,observedClass:f.observedClass??undefined}))};
    });
  }
}
if(process.env.MONITORIA_INFERENCE_SHARED_REFERENCE_LUNA==="1") {
 const ids=[...new Set(data.items.map(item=>item.ingestion_id).filter(id=>z.string().uuid().safeParse(id).success))].slice(0,100);
 if(ids.length){const review=await createAdminClient().rpc("inference_homolog_reference_read",{p_ingestions:ids});
 if(!review.error&&review.data)data.items=data.items.map(i=>({...i,lunaReview:review.data[i.ingestion_id]}));}
}
return dashboard(data,new URL(request.url).searchParams.get("auto")!=="0");
}catch{return page("<p>Dados temporariamente indisponíveis. <a href='"+path+"'>Atualizar</a></p>",false,503);}
}
export async function POST(request:Request) {
if(!isolatedInferencePreview())return new Response(null,{status:404});
const answer=(message:string,status:number,extra:Record<string,string>={})=>new Response(JSON.stringify({message}),{status,headers:{"Content-Type":"application/json","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff",...extra}});
const fetchSite=request.headers.get("sec-fetch-site");
if((fetchSite && fetchSite!=="same-origin")||request.headers.get("x-monitoria-pilot-login")!=="1")return answer("Acesso fora da página do piloto.",403);
if(!request.headers.get("content-type")?.startsWith("application/json"))return answer("Formato inválido.",400);
const raw=await request.text();if(raw.length>256)return answer("Formato inválido.",400);
let token:unknown;try{token=JSON.parse(raw).key;}catch{return answer("Formato inválido.",400);}
if(typeof token!=="string"||!format.test(token))return answer("Chave inválida.",401);
try{
const r=await snapshot(token);
if(r.status===401||r.status===403)return answer("Acesso inválido ou expirado.",401);
if(!r.ok)return answer("Serviço de consulta indisponível (HTTP "+r.status+").",503);
return answer("Acesso autorizado.",200,{"Set-Cookie":cookie+"="+token+"; Path="+path+"; Secure; HttpOnly; SameSite=Strict; Max-Age=28800"});
}catch{return answer("Serviço de consulta indisponível.",503);}
}
