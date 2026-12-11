"use client";
import { useActionState } from "react";
import { saveOfficialBranchCredential, type OfficialBranchState } from "./pdv-official-branch-actions";
import styles from "./integration-request.module.css";

export type OfficialBranchOption = { code:string; siteName:string; status:string; terminalCount:number };
const initial: OfficialBranchState = {status:"idle",message:""};

export function PdvOfficialBranchForm({branches}:{branches:OfficialBranchOption[]}) {
  const [state,action,pending] = useActionState(saveOfficialBranchCredential,initial);
  return <form action={action} className={styles.pdvPilotForm} autoComplete="off">
    <label>Local e filial
      <select name="branch" required defaultValue={branches.length===1?branches[0]!.code:""}>
        {branches.length>1?<option value="">Selecione o local</option>:null}
        {branches.map(b=><option key={b.code} value={b.code}>{b.siteName} · {b.code} · {b.status==="enabled"?"Configuração salva":"Aguardando token"}</option>)}
      </select>
    </label>
    <label>Token API da filial<input type="password" name="apiToken" autoComplete="new-password" maxLength={400} required /></label>
    <button type="submit" disabled={pending}>{pending?"Validando...":"Validar e salvar filial"}</button>
    {state.status!=="idle"?<p role="status" aria-live="polite">{state.message}</p>:null}
    <small className={styles.pdvPilotNote}>Use o token individual da filial. A credencial é protegida e a configuração das outras unidades permanece intacta.</small>
  </form>;
}
