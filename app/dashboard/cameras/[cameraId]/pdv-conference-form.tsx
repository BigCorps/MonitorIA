"use client";
import { useActionState } from "react";
import { type PdvCameraSaveState, savePdvConferenceBinding } from "./pdv-conference-actions";

const initialPdvCameraSaveState: PdvCameraSaveState = { status: "idle", message: "" };

export function PdvConferenceForm(props: {
  cameraId: string; zones: { id: string; name: string }[];
  branchCode: string; terminalId: string; zoneId: string;
}) {
  const [state, action, pending] = useActionState(savePdvConferenceBinding, initialPdvCameraSaveState);
  return <form action={action} style={{ display:"grid",gap:12,maxWidth:650 }}>
    <input type="hidden" name="cameraId" value={props.cameraId}/>
    <label style={{display:"grid",gap:5,fontSize:12}}>Código da filial
      <input name="branchCode" required maxLength={30} defaultValue={props.branchCode}
        placeholder="Código da filial selecionada" style={{padding:10,borderRadius:8,border:"1px solid #b9cad5"}} />
    </label>
    <label style={{display:"grid",gap:5,fontSize:12}}>Terminal do caixa
      <input name="terminalId" required maxLength={60} defaultValue={props.terminalId}
        placeholder="ID informado pelo PDV" style={{padding:10,borderRadius:8,border:"1px solid #b9cad5"}}/>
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
      {pending ? "Salvando..." : "Salvar vínculo em rascunho"}</button></div>
    {state.status!=="idle"?<p role="status" aria-live="polite">{state.message}</p>:null}
  </form>;
}
