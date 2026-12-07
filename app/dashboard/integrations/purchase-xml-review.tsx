"use client";
import {useEffect,useMemo,useState} from "react";
import styles from "./purchase-import.module.css";
import {parsePurchaseXml,suggestedFactor,basicCost,type Purchase,type PurchaseLine} from "@/src/pdv-legal/purchase-xml";
import {suggestFromHistory,type LearnedDecision} from "@/src/pdv-legal/purchase-mappings";
import type {PurchaseDraft} from "@/src/pdv-legal/purchase-draft";
import {exactPurchaseMatches,namePurchaseSuggestions,type CatalogProduct} from "@/src/pdv-legal/purchase-product-match";
type Product=CatalogProduct;
type Catalog={branches:{code:string;name:string}[];products:Product[]};
type Allocation={branchCode:string;quantity:number};
type Row={line:PurchaseLine;factor:string;productCode:string;approved:boolean;learned?:boolean;newProduct?:boolean;allocations?:Allocation[]};
type Note={purchase:Purchase;rows:Row[];branchCode:string;revision:number;dirty:boolean;message?:string};
const money=(n:number|null)=>n===null?"—":n.toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
const normalize=(v:string)=>v.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();
function candidates(line:PurchaseLine,catalog:Catalog|null){
  return catalog?exactPurchaseMatches(line,catalog.products):[];
}
function restore(d:PurchaseDraft):Note{
 return {purchase:d.purchase,branchCode:d.branchCode,revision:d.revision,dirty:false,rows:d.purchase.lines.map(line=>{
   const decision=d.decisions.find(x=>x.position===line.position);
   return {line,factor:decision?.factor??"",productCode:decision?.productCode??"",approved:decision?.approved??false,newProduct:decision?.newProduct,allocations:decision?.allocations};
 })};
}
function draftPayload(n:Note):PurchaseDraft{
 return {purchase:n.purchase,branchCode:n.branchCode,revision:n.revision,decisions:n.rows.map(r=>({position:r.line.position,factor:r.factor,productCode:r.productCode,approved:r.approved,newProduct:r.newProduct,allocations:r.allocations}))};
}
async function readSavedNote(key:string):Promise<Note|null>{
 const res=await fetch("/api/pdv/purchases/drafts?key="+encodeURIComponent(key),{cache:"no-store"});
 if(!res.ok)throw new Error("Histórico da nota indisponível.");
 const data=await res.json() as {drafts:PurchaseDraft[]};
 return data.drafts[0]?restore(data.drafts[0]):null;
}
async function persistNote(n:Note):Promise<number>{
 const res=await fetch("/api/pdv/purchases/drafts",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(draftPayload(n))});
 const data=await res.json() as {revision?:number;error?:string};
 if(!res.ok||!data.revision)throw new Error(data.error==="duplicate_note"?"Nota já salva. Reabra a conferência existente.":data.error==="revision_conflict"?"Outro usuário alterou a nota. Reabra a versão salva antes de continuar.":data.error==="invalid_draft"?"Revise fatores e distribuições.":"Não foi possível salvar a conferência.");
 return data.revision;
}
function ProductPicker({products,selected,onSelect,disabled,line}:{products:Product[];selected:string;onSelect:(code:string)=>void;disabled:boolean;line:PurchaseLine}){
 const [query,setQuery]=useState("");
 const [open,setOpen]=useState(false);
 const found=useMemo(()=>{if(!open)return [];const q=normalize(query);if(!q)return namePurchaseSuggestions(line,products);return products.filter(p=>normalize(p.name).includes(q)||p.ean.includes(q)||p.code===q).slice(0,12);},[products,query,line,open]);
 return <div className={styles.picker}><button type="button" disabled={disabled} onClick={()=>setOpen(!open)}>{selected?"Alterar associação":"Associar produto"}</button>
 {open&&<div className={styles.picker}>
 <input aria-label="Buscar produto por nome ou código" placeholder="Nome, EAN ou código" value={query} onChange={e=>setQuery(e.target.value)}/>
 {!query&&found.length>0&&<small>Sugestões por descrição — confirme marca, tamanho e embalagem.</small>}
 {found.map(p=><button type="button" key={p.code} disabled={disabled} onClick={()=>{onSelect(p.code);setOpen(false);setQuery("");}}>{p.name} · {p.code} · {p.unit}</button>)}
 {query&&!found.length&&<small>Nenhum produto encontrado.</small>}
 {selected&&<button type="button" disabled={disabled} onClick={()=>{onSelect("");setOpen(false);}}>Remover associação</button>}
 </div>}</div>;
}
export default function PurchaseXmlReview(){
 const [notes,setNotes]=useState<Note[]>([]);
 const [errors,setErrors]=useState<string[]>([]);
 const [progress,setProgress]=useState("");
 const [busy,setBusy]=useState(false);
 const [loading,setLoading]=useState(true);
 const [storageStatus,setStorageStatus]=useState("");
 const [filter,setFilter]=useState<"all"|"pending"|"factor"|"unmatched"|"new"|"approved">("all");
 const [catalog,setCatalog]=useState<Catalog|null>(null);
 const [catalogStatus,setCatalogStatus]=useState("");
 const [priceTables,setPriceTables]=useState<Record<string,{prices:Record<string,{cost:number|null;price:number|null}>;readAt:string}>>({});
 const [priceStatus,setPriceStatus]=useState<Record<string,string>>({});
 const [checkBranch,setCheckBranch]=useState("");
 async function loadPrices(branch:string){
   setPriceStatus(old=>({...old,[branch]:"Consultando..."}));
   try{
     const res=await fetch("/api/pdv/purchases/catalog?branch="+encodeURIComponent(branch),{cache:"no-store"});
     if(!res.ok){const detail=await res.json().catch(()=>({})) as {reason?:string};throw new Error(detail.reason==="provider_access_denied"?"O PDV Legal recusou o acesso à tabela de preços.":detail.reason==="duplicate_price"?"A tabela retornou produtos duplicados.":detail.reason==="branch_mismatch"?"O PDV retornou dados de outra filial.":detail.reason==="budget_unavailable"?"Limite de consultas ocupado. Tente novamente.":"Tabela de preços indisponível.");}
     const data=await res.json() as {branch:string;prices:{code:string;cost:number|null;price:number|null}[];readAt:string};
     if(data.branch!==branch)throw new Error("Filial incompatível.");
     setPriceTables(old=>({...old,[branch]:{prices:Object.fromEntries(data.prices.map(p=>[p.code,{cost:p.cost,price:p.price}])),readAt:data.readAt}}));
     const costs=data.prices.filter(p=>p.cost!==null).length;
     const prices=data.prices.filter(p=>p.price!==null).length;
     setPriceStatus(old=>({...old,[branch]:data.prices.length+" registros · "+costs+" com custo · "+prices+" com preço de venda."}));
   }catch(e){setPriceTables(old=>{const next={...old};delete next[branch];return next;});setPriceStatus(old=>({...old,[branch]:e instanceof Error?e.message:"Falha na consulta."}));}
 }
 const productIndex=useMemo(()=>new Map(catalog?.products.map(p=>[p.code,p])??[]),[catalog]);
 useEffect(()=>{
   let active=true;
   fetch("/api/pdv/purchases/drafts",{cache:"no-store"}).then(async res=>{
     if(!res.ok)throw new Error("Histórico indisponível. As notas podem ser conferidas, mas não serão salvas até a liberação do armazenamento.");
     const data=await res.json() as {drafts:PurchaseDraft[]};
     if(active){setNotes(data.drafts.map(restore));setStorageStatus("Histórico carregado: até 20 notas recentes. As sugestões consultam também as notas anteriores do fornecedor.");}
   }).catch(e=>{if(active)setStorageStatus(e instanceof Error?e.message:"Histórico indisponível.");}).finally(()=>{if(active)setLoading(false);});
   return ()=>{active=false;};
 },[]);
 async function loadCatalog(){
   setCatalogStatus("Consultando filiais e produtos...");
   try{
     const res=await fetch("/api/pdv/purchases/catalog",{cache:"no-store"});
     if(!res.ok)throw new Error("Catálogo indisponível ou ainda não autorizado. Nenhuma alteração foi feita.");
     const data=await res.json() as Catalog;
     setCatalog(data);setCatalogStatus(data.branches.length+" filiais e "+data.products.length+" produtos consultados.");
   }catch(e){setCatalogStatus(e instanceof Error?e.message:"Consulta indisponível.");}
 }
 async function upload(files:FileList|null){
   if(!files||busy||loading)return;
   setBusy(true);setErrors([]);
   const errors:string[]=[],newNotes:Note[]=[];
   if(files.length>20)errors.push("Foram selecionados mais de 20 arquivos. Apenas os primeiros 20 serão processados.");
   let resumed=0;
   const seen=new Set(notes.map(n=>n.purchase.key));
   const histories=new Map<string,Promise<LearnedDecision[]>>();
   const unavailable=new Set<string>();
   function readHistory(supplier:string){
     const existing=histories.get(supplier);if(existing)return existing;
     const pending=fetch("/api/pdv/purchases/history?supplier="+encodeURIComponent(supplier),{cache:"no-store"}).then(async res=>{if(!res.ok)throw new Error("history_unavailable");const data=await res.json() as {history:LearnedDecision[]};return data.history;}).catch(()=>{unavailable.add(supplier);return [];});
     histories.set(supplier,pending);return pending;
   }
   try{
     for(const file of Array.from(files).slice(0,20)){
       setProgress("Lendo "+file.name);
       try{
         if(file.size>2_000_000)throw new Error("Arquivo acima de 2 MB.");
         const purchase=parsePurchaseXml(await file.text());
         if(purchase.recipientTaxId!=="46865793000102")throw new Error("Destinatário ainda não autorizado no piloto.");
         if(seen.has(purchase.key))throw new Error("Nota já presente na conferência.");
         seen.add(purchase.key);
         setProgress("Verificando nota "+purchase.number);
         let existing:Note|null=null;
         let storageAvailable=true;
         try{existing=await readSavedNote(purchase.key);}catch{storageAvailable=false;}
         if(existing){newNotes.push({...existing,message:"Conferência anterior recuperada."});resumed++;continue;}
         setProgress("Consultando histórico de "+purchase.supplier);
         const history=await readHistory(purchase.supplierTaxId);
         const note:Note={purchase,branchCode:"",revision:0,dirty:true,rows:purchase.lines.map(line=>{const known=suggestFromHistory(purchase,line,history);const matches=candidates(line,catalog);return {line,factor:known?.factor??String(suggestedFactor(line)??""),productCode:known?.productCode??(matches.length===1?matches[0]!.code:""),approved:false,learned:!!known};})};
         if(storageAvailable){
           try{const revision=await persistNote(note);newNotes.push({...note,revision,dirty:false,message:"Rascunho salvo. Nenhuma alteração enviada ao PDV Legal."});}
           catch{let recovered:Note|null=null;try{recovered=await readSavedNote(purchase.key);}catch{}if(recovered){newNotes.push({...recovered,message:"Conferência anterior recuperada."});resumed++;}else newNotes.push({...note,message:"Rascunho ainda não salvo. Use Salvar conferência antes de sair."});}
         }else newNotes.push({...note,message:"Histórico indisponível. Rascunho ainda não salvo."});
       }catch(e){errors.push(file.name+": "+(e instanceof Error?e.message:"Falha na leitura."));}
     }
     setNotes(old=>[...old,...newNotes]);setErrors(errors);setProgress(newNotes.length+" nota(s) carregada(s), "+resumed+" recuperada(s) do histórico. Confira os itens."+(unavailable.size?" Histórico de alguns fornecedores indisponível; confira as associações manualmente.":""));
   }finally{setBusy(false);}
 }
 function change(key:string,position:string,patch:Partial<Row>){
   setNotes(old=>old.map(n=>n.purchase.key!==key?n:{...n,dirty:true,message:undefined,rows:n.rows.map(r=>r.line.position===position?{...r,...patch}:r)}));
 }
 function associateExact(key:string){
   if(!catalog)return;
   setNotes(old=>old.map(n=>n.purchase.key!==key?n:{...n,dirty:true,message:undefined,rows:n.rows.map(r=>{if(r.productCode||r.newProduct)return r;const m=candidates(r.line,catalog);return m.length===1?{...r,productCode:m[0]!.code,approved:false}:r;})}));
 }
 function chooseBranch(key:string,branchCode:string){
   setNotes(old=>old.map(n=>n.purchase.key!==key?n:{...n,branchCode,dirty:true,message:undefined,rows:n.rows.map(r=>({...r,approved:false}))}));
 }
 async function saveOne(n:Note){
   try{
     const revision=await persistNote(n);
     setNotes(old=>old.map(x=>x.purchase.key!==n.purchase.key?x:{...x,revision,dirty:false,message:"Conferência salva. Nada enviado ao PDV Legal."}));
     return true;
   }catch(e){setNotes(old=>old.map(x=>x.purchase.key!==n.purchase.key?x:{...x,message:e instanceof Error?e.message:"Falha ao salvar."}));return false;}
 }
 async function save(n:Note){
   if(busy||loading)return;
   setBusy(true);try{await saveOne(n);}finally{setBusy(false);}
 }
 async function saveAll(){
   if(busy||loading)return;
   const pending=notes.filter(n=>n.dirty);
   if(!pending.length)return;
   setBusy(true);let saved=0;
   try{for(const [i,n] of pending.entries()){setProgress("Salvando "+(i+1)+" de "+pending.length+" notas...");if(await saveOne(n))saved++;}
   setProgress(saved+" de "+pending.length+" notas salvas. "+(saved<pending.length?"Confira as mensagens nas notas pendentes.":"Nenhum envio ao PDV Legal."));}
   finally{setBusy(false);}
 }
 async function reopen(n:Note){
   if(busy||loading)return;
   if(n.dirty&&!window.confirm("Descartar as alterações ainda não salvas desta nota e abrir a versão salva?"))return;
   setBusy(true);try{const saved=await readSavedNote(n.purchase.key);if(!saved)throw new Error("Nenhuma versão salva foi localizada.");setNotes(old=>old.map(x=>x.purchase.key===n.purchase.key?{...saved,message:"Versão salva recuperada."}:x));}
   catch(e){setNotes(old=>old.map(x=>x.purchase.key===n.purchase.key?{...x,message:e instanceof Error?e.message:"Falha ao recuperar nota."}:x));}finally{setBusy(false);}
 }
 const total=notes.reduce((a,n)=>a+n.rows.length,0),approved=notes.reduce((a,n)=>a+n.rows.filter(r=>r.approved).length,0);
 const validFactor=(r:Row)=>r.factor!==""&&Number.isFinite(Number(r.factor))&&Number(r.factor)>0&&Number(r.factor)<=10000;
 const missingFactor=notes.reduce((s,n)=>s+n.rows.filter(r=>!validFactor(r)).length,0);
 const unmatched=notes.reduce((s,n)=>s+n.rows.filter(r=>!r.productCode&&!r.newProduct).length,0);
 const newProducts=notes.reduce((s,n)=>s+n.rows.filter(r=>r.newProduct).length,0);
 const visible=(r:Row)=>filter==="all"||(filter==="pending"&&!r.approved)||(filter==="factor"&&!validFactor(r))||(filter==="unmatched"&&!r.productCode&&!r.newProduct)||(filter==="new"&&r.newProduct)||(filter==="approved"&&r.approved);
 return <section className={styles.panel} aria-label="Importações de notas de compra">
 <div className={styles.card}>
 <div className={styles.heading}><div><h2>Notas de compra (XML)</h2><p>Importe, confira e salve os produtos de suas notas fiscais.</p></div><span className={styles.badge}>Somente conferência</span></div>
 <div className={styles.stats}>{[{n:"Notas",v:notes.length},{n:"Itens",v:total},{n:"Conferidos",v:approved}].map(x=><div key={x.n} className={styles.stat}><span>{x.n}</span><strong>{x.v}</strong></div>)}</div>
 <div className={styles.actions}><button type="button" onClick={loadCatalog} disabled={busy||catalogStatus.startsWith("Consultando")}>{catalog?"Atualizar catálogo":"Consultar filiais e catálogo"}</button>
 <label className={styles.upload} aria-disabled={busy||loading}>Importar XMLs<input type="file" accept=".xml,text/xml,application/xml" multiple disabled={busy||loading} onChange={e=>{void upload(e.target.files);e.target.value="";}}/></label></div>
 {catalogStatus&&<p className={styles.status} role="status">{catalogStatus}</p>}
 {catalog&&<details className={styles.notice}><summary>Verificar custos e preços por filial</summary><div className={styles.picker}><label className={styles.field}>Filial<select value={checkBranch} onChange={e=>setCheckBranch(e.target.value)}><option value="">Selecione</option>{catalog.branches.map(b=><option key={b.code} value={b.code}>{b.name}</option>)}</select></label><button type="button" disabled={busy||!checkBranch||priceStatus[checkBranch]==="Consultando..."} onClick={()=>void loadPrices(checkBranch)}>Consultar tabela da filial</button>{checkBranch&&priceStatus[checkBranch]&&<p role="status">{priceStatus[checkBranch]}</p>}<small>Consulta de leitura; não modifica preços ou estoque.</small></div></details>}
 <small>Até 20 arquivos por envio, de até 2 MB cada. Os rascunhos são salvos automaticamente quando o armazenamento está disponível.</small>
 {notes.some(n=>n.dirty)&&<button className={styles.primary} type="button" disabled={busy||loading} onClick={()=>void saveAll()}>Salvar todas as conferências pendentes ({notes.filter(n=>n.dirty).length})</button>}
 <small role="status">{loading?"Carregando histórico...":storageStatus}</small>
 {progress&&<p className={styles.status} role="status">{progress}</p>}
 {errors.map((e,i)=><p key={i} className={styles.error} role="alert">{e}</p>)}
 </div>
 {!notes.length&&!loading&&<div className={styles.empty}>Nenhuma nota importada. Selecione seus XMLs para começar.</div>}
 {notes.length>0&&<div className={styles.card}><div className={styles.heading}><h3>Conferência dos itens</h3><small>{approved} de {total} conferidos</small></div><progress aria-label="Progresso da conferência" value={approved} max={total||1} style={{width:"100%",accentColor:"#159278"}}/><label className={styles.field}>Mostrar itens<select value={filter} onChange={e=>setFilter(e.target.value as typeof filter)}><option value="all">Todos ({total})</option><option value="pending">Pendentes ({total-approved})</option><option value="factor">Sem fator de conversão ({missingFactor})</option><option value="unmatched">Sem associação ({unmatched})</option><option value="new">Novos produtos ({newProducts})</option><option value="approved">Conferidos ({approved})</option></select></label></div>}
 {notes.map(n=><article key={n.purchase.key} className={styles.note}>
 <div className={styles.heading}><h3>{n.purchase.supplier} — NF-e {n.purchase.number}</h3><span className={styles.badge}>{n.dirty?"Em revisão":"Salva"}</span></div>
 <small>Destinatário: {n.purchase.recipientTaxId} · Chave: {n.purchase.key}</small>
 <p>{n.dirty?"Alterações não salvas":"Conferência salva"} · revisão {n.revision||"nova"}</p>
 <div className={styles.stats}>{[{n:"Itens",v:n.rows.length},{n:"Conferidos",v:n.rows.filter(r=>r.approved).length},{n:"Valor básico",v:money(n.rows.reduce((s,r)=>s+r.line.gross-r.line.discount+r.line.freight+r.line.insurance+r.line.other,0))}].map(x=><div className={styles.stat} key={x.n}><span>{x.n}</span><strong style={{fontSize:typeof x.v==="string"?14:undefined}}>{x.v}</strong></div>)}</div>
 <label className={styles.field}>Filial de conferência (não movimenta estoque)<select disabled={busy||!catalog} value={n.branchCode} onChange={e=>chooseBranch(n.purchase.key,e.target.value)}><option value="">Selecione</option>{n.branchCode&&!catalog?.branches.some(b=>b.code===n.branchCode)&&<option value={n.branchCode}>{n.branchCode} (a validar)</option>}{catalog?.branches.map(b=><option key={b.code} value={b.code}>{b.name} ({b.code})</option>)}</select></label>
 {n.branchCode&&<div><button type="button" disabled={busy||!catalog?.branches.some(b=>b.code===n.branchCode)||priceStatus[n.branchCode]==="Consultando..."} onClick={()=>void loadPrices(n.branchCode)}>Consultar custos e preços da filial</button> <small role="status">{priceStatus[n.branchCode]} {priceTables[n.branchCode]&&" · "+new Date(priceTables[n.branchCode]!.readAt).toLocaleString("pt-BR")}</small></div>}
 <div className={styles.actions}><button type="button" disabled={busy||!catalog} onClick={()=>associateExact(n.purchase.key)}>Associar códigos de barras únicos</button><small>As associações sugeridas ainda precisam de conferência.</small></div>
 <div className={styles.tableWrap}><table className={styles.table}><thead><tr>{["Produto / EAN","Compra","Associação PDV","Fator sugerido/editável","Quantidade","Custo PDV","Custo XML básico","Venda atual","Conferido"].map(h=><th key={h} style={{textAlign:"left",padding:8}}>{h}</th>)}</tr></thead><tbody>
 {n.rows.filter(visible).map(r=>{
   const l=r.line,factor=Number(r.factor),valid=r.factor!==""&&Number.isFinite(factor)&&factor>0&&factor<=10000;
   const matches=candidates(l,catalog),selected=productIndex.get(r.productCode);
   const current=priceTables[n.branchCode]?.prices[r.productCode];
   const nextCost=valid?basicCost(l,factor):null;
   const delta=nextCost!==null&&current?.cost!=null&&current.cost>0?(nextCost/current.cost-1)*100:null;
   const allocated=(r.allocations??[]).reduce((s,a)=>s+a.quantity,0);
   const allocationValid=!(r.allocations?.length)||(Math.abs(allocated-l.quantity*factor)<=1e-7&&r.allocations.every(a=>catalog?.branches.some(b=>b.code===a.branchCode)));
   const canApprove=valid&&!!selected&&!r.newProduct&&allocationValid&&!!catalog?.branches.some(b=>b.code===n.branchCode);
   return <tr key={l.position}>
   <td data-label="Produto">{l.description}<br/><small>{l.ean||"Sem GTIN"} / {l.taxEan||"—"} · ref. {l.supplierCode}</small></td>
   <td data-label="Compra">{l.quantity} {l.unit}<br/>{money(l.gross-l.discount)}</td>
   <td data-label="Associação PDV"><div>{r.learned&&<div><small>Associação sugerida pelo histórico — reconfirmar</small></div>}{selected?selected.name+" (#"+selected.code+")":r.productCode?"Código "+r.productCode+" — a validar":matches.length===1?"Candidato: "+matches[0]!.name:matches.length>1?"Múltiplos candidatos":catalog?"Sem correspondência por EAN":"Catálogo não consultado"}
   {!r.newProduct&&!r.productCode&&matches.length===1&&<button type="button" disabled={busy} onClick={()=>change(n.purchase.key,l.position,{productCode:matches[0]!.code,approved:false})}>Usar candidato</button>}
   {r.newProduct?<p className={styles.notice}>Novo produto — cadastro pendente de homologação.</p>:catalog&&<ProductPicker line={l} products={catalog.products} selected={r.productCode} disabled={busy} onSelect={productCode=>change(n.purchase.key,l.position,{productCode,approved:false,newProduct:false})}/>}
   {!r.productCode&&catalog&&<button type="button" disabled={busy} onClick={()=>change(n.purchase.key,l.position,{newProduct:!r.newProduct,approved:false})}>{r.newProduct?"Voltar à associação":"Marcar como novo produto"}</button>}</div></td>
   <td data-label="Fator"><input aria-label={"Fator de "+l.description} type="number" min="0.0001" max="10000" step="any" value={r.factor} disabled={busy} onChange={e=>change(n.purchase.key,l.position,{factor:e.target.value,approved:false,allocations:undefined})}/></td>
   <td data-label="Quantidade"><div>{valid?l.quantity*factor:"Pendente"}{valid&&catalog&&<details className={styles.picker}><summary>Distribuir entre filiais</summary>{catalog.branches.map(b=><label key={b.code} className={styles.field}>{b.name}<input type="number" min="0" step="any" disabled={busy} value={r.allocations?.find(a=>a.branchCode===b.code)?.quantity??""} onChange={e=>{const q=Number(e.target.value);if(!Number.isFinite(q)||q<0)return;const rest=(r.allocations??[]).filter(a=>a.branchCode!==b.code);const next=q>0?[...rest,{branchCode:b.code,quantity:q}]:rest;change(n.purchase.key,l.position,{allocations:next,approved:false});}}/></label>)}<small>Distribuído: {allocated} de {l.quantity*factor}. {allocated>l.quantity*factor+1e-7?"Quantidade excedida":allocationValid?"":"Distribuição incompleta"}</small><button type="button" disabled={busy} onClick={()=>change(n.purchase.key,l.position,{allocations:[],approved:false})}>Limpar distribuição</button></details>}</div></td><td data-label="Custo PDV">{money(current?.cost??null)}</td><td data-label="Custo XML"><div>{money(nextCost)}{delta!==null&&<small style={{display:"block"}}>{delta>0?"+":""}{delta.toFixed(1).replace(".",",")}% vs. custo atual</small>}</div></td><td data-label="Venda atual">{money(current?.price??null)}</td>
   <td data-label="Conferido"><input aria-label={"Conferir "+l.description} type="checkbox" checked={r.approved} disabled={busy||(!canApprove&&!r.approved)} onChange={e=>change(n.purchase.key,l.position,{approved:e.target.checked&&canApprove})}/></td>
   </tr>;
 })}
 </tbody></table>{!n.rows.some(visible)&&<p className={styles.empty}>Nenhum item corresponde ao filtro nesta nota.</p>}</div>
 <div className={styles.actions}><button className={styles.primary} type="button" disabled={busy||loading||!n.dirty} onClick={()=>void save(n)}>Salvar conferência</button>{(n.revision>0||n.message?.includes("já salva"))&&<button type="button" disabled={busy||loading} onClick={()=>void reopen(n)}>Reabrir versão salva</button>}</div>
 {n.message&&<p role="status">{n.message}</p>}
 </article>)}
 <details className={styles.notice}><summary>Sobre a conferência e o cálculo de custos</summary><p>Nenhuma alteração é enviada ao PDV Legal. Os dados interpretados são salvos, não o XML original. Confirme todos os fatores. O custo básico inclui desconto, frete, seguro e outras despesas informadas no item; não é o custo fiscal definitivo. O protocolo é conferido estruturalmente, sem validação de assinatura ou cancelamento na SEFAZ.</p></details>
 </section>;
}
