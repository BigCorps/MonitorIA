"use client";
import {useState} from "react";
import {parsePurchaseXml,suggestedFactor,basicCost,type Purchase,type PurchaseLine} from "@/src/pdv-legal/purchase-xml";
type Row = {line:PurchaseLine;factor:string;approved:boolean};
type Note = {purchase:Purchase;rows:Row[]};
const money=(n:number|null)=>n===null?"—":n.toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
export default function PurchaseXmlReview(){
  const [notes,setNotes]=useState<Note[]>([]);
  const [errors,setErrors]=useState<string[]>([]);
  const [progress,setProgress]=useState("");
  const [busy,setBusy]=useState(false);
  const [catalog,setCatalog]=useState<{branches:{code:string;name:string}[];products:{code:string;name:string;ean:string;unit:string}[]}|null>(null);
  const [catalogStatus,setCatalogStatus]=useState("");
  const [branch,setBranch]=useState("");
  async function loadCatalog(){
    setCatalogStatus("Consultando filiais e produtos...");
    try{
      const res=await fetch("/api/pdv/purchases/catalog",{cache:"no-store"});
      if(!res.ok)throw new Error("Não foi possível consultar a API. Tente novamente mais tarde.");
      const data=await res.json() as NonNullable<typeof catalog>;
      setCatalog(data);setCatalogStatus(data.branches.length+" filiais e "+data.products.length+" produtos consultados.");
    }catch(e){setCatalogStatus(e instanceof Error?e.message:"Consulta indisponível.");}
  }
  async function upload(files:FileList|null){
    if(!files||busy)return;
    setBusy(true);setErrors([]);
    const errors:string[]=[], newNotes:Note[]=[];
    const seen=new Set(notes.map(n=>n.purchase.key));
    try {
      for(const file of Array.from(files).slice(0,20)){
        setProgress("Lendo "+file.name);
        try {
          if(file.size>2_000_000)throw new Error("Arquivo acima de 2 MB.");
          const purchase=parsePurchaseXml(await file.text());
          if(seen.has(purchase.key))throw new Error("Nota repetida nesta sessão.");
          seen.add(purchase.key);
          newNotes.push({purchase,rows:purchase.lines.map(line=>({line,factor:String(suggestedFactor(line)??""),approved:false}))});
        }catch(e){errors.push(file.name+": "+(e instanceof Error?e.message:"Falha na leitura."));}
      }
      setNotes(old=>[...old,...newNotes]);setErrors(errors);setProgress(newNotes.length+" nota(s) lida(s). Confira os itens.");
    }finally{setBusy(false);}
  }
  function change(key:string,position:string,patch:Partial<Row>){
    setNotes(old=>old.map(n=>n.purchase.key!==key?n:{...n,rows:n.rows.map(r=>r.line.position===position?{...r,...patch}:r)}));
  }
  const total=notes.reduce((a,n)=>a+n.rows.length,0), approved=notes.reduce((a,n)=>a+n.rows.filter(r=>r.approved).length,0);
  return <section style={{display:"grid",gap:16,maxWidth:"100%"}}>
    <h2>Notas de compra (XML) — revisão piloto</h2>
    <p>Modo de conferência: os arquivos são lidos no navegador. Não há envio de alterações ao PDV Legal nem armazenamento permanente nesta versão.</p>
    <button type="button" onClick={loadCatalog} disabled={catalogStatus.startsWith("Consultando")}>Consultar filiais e catálogo</button>
    <p role="status">{catalogStatus}</p>
    {catalog&&<label>Filial para conferência (não movimenta estoque)<select value={branch} onChange={e=>setBranch(e.target.value)}><option value="">Selecione</option>{catalog.branches.map(b=><option key={b.code} value={b.code}>{b.name} ({b.code})</option>)}</select></label>}
    <label>Selecione até 20 XMLs (2 MB por arquivo)<input type="file" accept=".xml,text/xml,application/xml" multiple disabled={busy} onChange={e=>{void upload(e.target.files);}} /></label>
    <p role="status">{progress} · {notes.length} notas · {total} itens · {approved} conferidos</p>
    {errors.map((e,i)=><p key={i} role="alert">{e}</p>)}
    {notes.map(n=><article key={n.purchase.key} style={{border:"1px solid #ccd5da",borderRadius:12,padding:16,overflowX:"auto"}}>
      <h3>{n.purchase.supplier} — NF-e {n.purchase.number}</h3>
      <p>Destinatário: {n.purchase.recipientTaxId}. Chave: {n.purchase.key}</p>
      <table style={{width:"100%",borderCollapse:"collapse",minWidth:750}}><thead><tr>{["Produto / EAN","Compra","Candidato PDV","Fator sugerido/editável","Quantidade","Custo básico","Conferido"].map(h=><th key={h} style={{textAlign:"left",padding:8}}>{h}</th>)}</tr></thead><tbody>
      {n.rows.map(r=>{
        const l=r.line, factor=Number(r.factor), valid=r.factor!==""&&Number.isFinite(factor)&&factor>0&&factor<=10000;
        const eans=[l.ean,l.taxEan].filter(x=>/^\d{8}$|^\d{12,14}$/.test(x));
        const matches=catalog?.products.filter(p=>eans.includes(p.ean))??[];
        return <tr key={l.position} style={{borderTop:"1px solid #dce3e6"}}>
          <td style={{padding:8}}>{l.description}<br/><small>{l.ean||"Sem GTIN"} / {l.taxEan||"—"} · ref. {l.supplierCode}</small></td>
          <td>{l.quantity} {l.unit}<br/>{money(l.gross-l.discount)}</td>
          <td>{matches.length===1?matches[0]!.name+" (#"+matches[0]!.code+")":matches.length>1?"Múltiplos candidatos":catalog?"Sem correspondência por EAN":"Catálogo não consultado"}</td>
          <td><input aria-label={"Fator de "+l.description} type="number" min="0.0001" max="10000" step="any" value={r.factor} onChange={e=>change(n.purchase.key,l.position,{factor:e.target.value,approved:false})} style={{width:85}}/></td>
          <td>{valid?l.quantity*factor:"Pendente"}</td><td>{money(valid?basicCost(l,factor):null)}</td>
          <td><input aria-label={"Conferir "+l.description} type="checkbox" checked={r.approved} disabled={!valid} onChange={e=>change(n.purchase.key,l.position,{approved:e.target.checked})}/></td>
        </tr>;
      })}
      </tbody></table>
    </article>)}
    <p>Todos os fatores precisam de confirmação. Custo básico inclui desconto, frete, seguro e outras despesas informadas no item; não representa custo fiscal definitivo. A autenticação do protocolo é apenas estrutural, sem verificação de assinatura ou cancelamento na SEFAZ. Nenhum botão de escrita está disponível.</p>
  </section>;
}
