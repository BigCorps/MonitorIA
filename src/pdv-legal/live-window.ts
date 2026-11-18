import type { SyncWindow } from "./sync-plan";

/** Primeira consulta começa na ativação da câmera e não antes dela. */
export function nextLivePdvWindow(input:Readonly<{
  activatedAt:string; lastSuccessfulAt:string|null; now:string;
}>):SyncWindow|null {
  const start=Date.parse(input.activatedAt),now=Date.parse(input.now);
  const last=input.lastSuccessfulAt===null?null:Date.parse(input.lastSuccessfulAt);
  if(!Number.isFinite(start)||!Number.isFinite(now)||
     start>now || (last!==null&&(!Number.isFinite(last)||last<start||last>now)))
    throw new Error("pdv_live_window_invalid");
  const end=now-60_000; // consultar cedo; overlap recupera vendas que ainda não chegaram à nuvem
  if(end<=start || (last!==null&&end-last<60_000))return null;
  const from=last===null?start:Math.max(start,last-300_000);
  // Uma janela de recuperação de até 60 min permite alcançar o presente
  // depois de atrasos do agendador, sem pular períodos fiscais. O orçamento
  // por requisição e o limite de páginas/vendas continuam no worker.
  const to=Math.min(from+60*60_000,end);
  if(to<=from)return null;
  return {from:new Date(from).toISOString(),to:new Date(to).toISOString(),recheck:last!==null};
}
