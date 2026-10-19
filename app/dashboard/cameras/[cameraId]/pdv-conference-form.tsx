"use client";
import { useActionState, useState } from "react";
import type { PdvAuthorizedBranch } from "@/src/pdv-legal/authorized-terminals";
import { type PdvCameraSaveState, savePdvConferenceBinding } from "./pdv-conference-actions";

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
