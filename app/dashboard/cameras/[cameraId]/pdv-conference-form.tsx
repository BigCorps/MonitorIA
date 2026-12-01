"use client";
import { useActionState, useState } from "react";
import type { PdvAuthorizedBranch } from "@/src/pdv-legal/authorized-terminals";
import { type PdvCameraSaveState, savePdvConferenceBinding, saveSharedPdvConference } from "./pdv-conference-actions";

const initialPdvCameraSaveState: PdvCameraSaveState = { status: "idle", message: "" };

export function PdvConferenceForm(props: {
  cameraId: string; zones: { id: string; name: string }[];
  branchCode: string; terminalId: string; zoneId: string;
  branches: PdvAuthorizedBranch[];
}) {
  const [state, action, pending] = useActionState(savePdvConferenceBinding, initialPdvCameraSaveState);
  const [branchCode, setBranchCode] = useState(props.branches.some(b => b.code === props.branchCode) ? props.branchCode : "");
  const [terminalId, setTerminalId] = useState(props.terminalId);
  const terminals = props.branches.find(b => b.code === branchCode)?.terminalIds ?? [];
  return <form action={action} style={{ display:"grid",gap:12,maxWidth:650 }}>
    <input type="hidden" name="cameraId" value={props.cameraId}/>
    <label style={{display:"grid",gap:5,fontSize:12}}>Filial
      <select name="branchCode" required value={branchCode} onChange={e => { setBranchCode(e.target.value); setTerminalId(""); }}
        style={{padding:10,borderRadius:8,border:"1px solid #b9cad5"}}>
        <option value="" disabled>Selecione a filial</option>
        {props.branches.map(b => <option key={b.code} value={b.code}>{b.name}</option>)}
      </select>
    </label>
    <label style={{display:"grid",gap:5,fontSize:12}}>Terminal do caixa
      <select name="terminalId" required value={terminals.includes(terminalId) ? terminalId : ""} disabled={!branchCode}
        onChange={e => setTerminalId(e.target.value)} style={{padding:10,borderRadius:8,border:"1px solid #b9cad5"}}>
        <option value="" disabled>Selecione o terminal</option>
        {terminals.map(id => <option key={id} value={id}>{`Caixa · identificação final ${id.slice(-4)}`}</option>)}
      </select>
    </label>
    <label style={{display:"grid",gap:5,fontSize:12}}>Área de conferência
      <select name="zoneId" defaultValue={props.zoneId} required
        style={{padding:10,borderRadius:8,border:"1px solid #b9cad5"}}>
        <option value="" disabled>Selecione uma zona do perfil ativo</option>
        {props.zones.map(z=><option key={z.id} value={z.id}>{z.name}</option>)}
      </select>
    </label>
    <div><button type="submit" disabled={pending}
      style={{border:0,borderRadius:8,background:"#15765c",color:"#fff",padding:"11px 16px",cursor:"pointer"}}>
      {pending ? "Salvando..." : "Salvar configuração"}</button></div>
    {state.status!=="idle"?<p role="status" aria-live="polite">{state.message}</p>:null}
  </form>;
}

export function SharedPdvConferenceForm(props:{
 cameraId:string;profileId:string;enabled:boolean;zones:ReadonlyArray<{id:string;name:string;terminalId:string}>;
}){
 const [state,action,pending]=useActionState(saveSharedPdvConference,initialPdvCameraSaveState);
 const [mode,setMode]=useState(props.enabled?"shared":"individual");
 return <form action={action} style={{display:"grid",gap:12,border:"1px solid #b9cad5",borderRadius:12,padding:16}}>
  <input type="hidden" name="cameraId" value={props.cameraId}/>
  <input type="hidden" name="profileId" value={props.profileId}/>
  <div className="panel-title-row"><div><span>DOIS PDVs NA MESMA CÂMERA</span><h3 style={{margin:"4px 0"}}>Modo de conferência</h3></div><span className={props.enabled?"online-chip":"status-chip"}>{props.enabled?"Compartilhada ativa":"Individual"}</span></div>
  <fieldset style={{display:"grid",gap:10,border:0,padding:0,margin:0}} disabled={pending}>
   <legend style={{fontSize:12,marginBottom:8}}>Escolha como analisar os balcões</legend>
   <label style={{display:"flex",alignItems:"flex-start",gap:9,border:"1px solid #b9cad5",borderRadius:8,padding:12}}>
    <input type="radio" name="mode" value="individual" checked={mode==="individual"} onChange={()=>setMode("individual")}/>
    <span><strong>PDVs individuais</strong><br/><small>Uma zona exclusiva para cada caixa.</small></span>
   </label>
   <label style={{display:"flex",alignItems:"flex-start",gap:9,border:"1px solid #b9cad5",borderRadius:8,padding:12}}>
    <input type="radio" name="mode" value="shared" checked={mode==="shared"} onChange={()=>setMode("shared")}/>
    <span><strong>PDVs com área compartilhada</strong><br/><small>Analisa ambos os balcões quando a cobertura fiscal permite e não há outra compra concorrente. Em caso de dúvida, mantém a zona individual.</small></span>
   </label>
  </fieldset>
  <div style={{display:"grid",gap:6,fontSize:13}}><strong>Zonas vinculadas</strong>
   {props.zones.map(z=><div key={z.id} style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}><span aria-hidden="true" style={{width:9,height:9,borderRadius:"50%",background:"#15765c"}}/><span>{z.name}</span><small>· Caixa final {z.terminalId.slice(-4)}</small></div>)}
  </div>
  <p style={{margin:0,fontSize:12,lineHeight:1.6}}>As zonas permanecem separadas no desenho. O modo compartilhado combina as duas áreas apenas nas vendas elegíveis, sem incluir o corredor. A conferência poderá aguardar até 25 minutos pela confirmação fiscal; a gravação continua normalmente.</p>
  <div><button type="submit" disabled={pending} style={{border:0,borderRadius:8,background:"#15765c",color:"#fff",padding:"11px 16px",cursor:"pointer"}}>{pending?"Salvando...":"Salvar modo de conferência"}</button></div>
  {state.status!=="idle"?<p role="status" aria-live="polite" style={{margin:0}}>{state.message}</p>:null}
 </form>;
}
