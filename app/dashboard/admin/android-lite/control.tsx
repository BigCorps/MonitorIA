"use client";
import {useActionState, useState} from "react";
import {configureLite, type Result} from "./actions";
import type {LiteSettings} from "@/src/lib/android-lite";
import css from "./control.module.css";

export function LiteControl({row,ready}:{row?:LiteSettings;ready:boolean}) {
  const [state,action,pending]=useActionState<Result,FormData>(configureLite,{message:""});
  const [revealed,show]=useState(false);
  const channels=row?.channels??Array.from({length:8},(_,i)=>({channel:i+1,stream:2,cameraId:""}));
  return <form action={action} className={css.editor} autoComplete="off">
    {row?<><input type="hidden" name="id" value={row.id}/><input type="hidden" name="revision" value={row.revision}/></>:
      <div className={css.grid}>
        <label>ID da unidade<input required name="site" placeholder="UUID"/></label>
        <label>ID do agente Linux da VM<input required name="agent" placeholder="UUID"/></label>
        <label>Porta TLS reservada na VM<input required type="number" min={21000} max={21999} name="port" placeholder="21000 a 21999"/></label>
      </div>}
    {!row&&<p>Preencha de um a quatro canais. Use os IDs das câmeras que já estão vinculadas à unidade e à VM.</p>}
    <div className={css.grid}>{channels.map(c=><div className={css.channel} key={c.channel}>
      <label>Canal {c.channel}{row?<code>{c.cameraId}</code>:<input name={"camera"+c.channel} placeholder="ID da câmera"/>}</label>
      <select aria-label={"Qualidade do canal "+c.channel} name={"stream"+c.channel} defaultValue={String(c.stream)}>
        {row&&<option value="0">Pausado</option>}
        <option value="2">Secundário · menor consumo</option>
        <option value="1">Principal · mais detalhes</option>
      </select>
    </div>)}</div>
    <div className={css.toolbar}>
      <label>Validade em dias a partir de agora<input type="number" required min={1} max={30} name="days" defaultValue={7}/></label>
      <button name="action" value={row?"update":"create"} disabled={pending||!ready}>
        {row?"Salvar canais e renovar":"Emitir acesso"}</button>
      {row&&<button disabled={pending} formNoValidate className={css.revoke} name="action" value="revoke"
        onClick={e=>{if(!window.confirm("Revogar o acesso? Será necessário um novo código no aparelho."))e.preventDefault();}}>Revogar acesso</button>}
    </div>
    <p role="status">{state.message}</p>
    {state.key&&<div className={css.private}>
      <p>Instalação da VM</p><code>{state.id}</code>
      <p>Resumo SHA-256 para configurar a VM</p><code>{state.digest}</code>
      <p>O código é exclusivo do aparelho. Não envie por mensagem.</p>
      <button type="button" onClick={()=>show(!revealed)}>{revealed?"Ocultar código":"Mostrar código de instalação"}</button>
      {revealed&&<code>{state.key}</code>}
    </div>}
  </form>;
}
