"use client";
import {useActionState} from "react";
import {issueDreamsAndroidRecoveryCommand} from "./actions";
const labels:Record<string,string>={diagnostics:"Atualizar diagnóstico",restart_capture:"Reconectar câmera e detector",recover_video:"Recuperar processamento de vídeo",economy_on:"Ativar modo econômico",economy_auto:"Voltar ao modo automático"};
const fields:Record<string,string>={thermalStatus:"Estado térmico",availableRamBytes:"RAM disponível (bytes)",controlStage:"Etapa de controle",videoWorkStage:"Etapa de vídeo",videoRecoveryAttempts:"Tentativas de vídeo",processRecoveryAttempts:"Tentativas de processo",detectorHealthyCount:"Detectores saudáveis",detectorProcessedFrames:"Quadros processados",detectorMaxAgeSeconds:"Idade do detector (s)",supervisorAgeSeconds:"Idade do supervisor (s)",lastInternalFailure:"Última falha interna",emergencyMode:"Modo econômico",remoteRecoveryEnabled:"Recuperação remota"};
const commandStates:Record<string,string>={queued:"aguardando",delivered:"entregue",acknowledged:"confirmado pelo APK",expired:"expirado"};
const receiptStates:Record<string,string>={accepted:"ação aceita",deferred:"adiada por proteção",rejected:"rejeitada",interrupted:"interrompida"};
const date=(value:string|null)=>value?new Date(value).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"}):"—";
export function DreamsAndroidRecoveryForm({ready,agent,commands}:{ready:boolean;agent:{version:string|null;last_heartbeat_at:string|null;metadata:Record<string,unknown>|null}|null;commands:Array<{id:string;kind:string;status:string;result:string|null;created_at:string;expires_at:string;acknowledged_at:string|null}>}){
 const [state,action,pending]=useActionState(issueDreamsAndroidRecoveryCommand,{message:""});
 const status=(c:typeof commands[number])=>["queued","delivered"].includes(c.status)&&Date.parse(c.expires_at)<=Date.now()?"expirado":(commandStates[c.status]??c.status);
 return <section style={{marginTop:24,border:"1px solid #ddd",borderRadius:12,padding:24}}>
 <h2>Diagnóstico e recuperação do Agent</h2><p>Versão: {agent?.version??"—"} · Último heartbeat: {date(agent?.last_heartbeat_at??null)} (Brasília)</p>
 <dl>{Object.entries(fields).map(([key,label])=><div key={key}><dt>{label}</dt><dd>{String(agent?.metadata?.[key]??"—").slice(0,120)}</dd></div>)}</dl>
 <form action={action}><label htmlFor="recovery-kind">Comando restrito</label>{" "}<select id="recovery-kind" name="kind" disabled={!ready||pending}>{Object.entries(labels).map(([kind,label])=><option value={kind} key={kind}>{label}</option>)}</select>{" "}<button type="submit" className="panel-primary-action" disabled={!ready||pending}>{pending?"Enviando…":"Enviar comando"}</button></form>
 {!ready&&<p>Recuperação remota exige APK 0.2.23, autorização local e piloto ativo.</p>}
 {state.message&&<p role="status">{state.message}</p>}
 <h3>Histórico de comandos</h3><p>Uma confirmação indica a resposta do APK, não prova que os frames ou vídeos voltaram. Confira a telemetria.</p>
 {commands.map(c=><p key={c.id}>{date(c.created_at)} — {labels[c.kind]??c.kind}: {status(c)}{c.result?" / "+(receiptStates[c.result]??c.result):""}</p>)}
 </section>;
}
