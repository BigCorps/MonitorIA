"use client";
import { useState } from "react";
import type { SanitizedVisualResult } from "@/src/pdv-legal/visual-result";
import { readPilotReport, type PilotReport } from "@/src/pdv-legal/pilot-report";

type Props={organizationId:string;sessionId:string;cameraId:string;zoneId:string;branchId:string;terminalId:string;reason:string;gapCount:number;
  clips:readonly {assetId:string;eventId:string}[];storedResult?:SanitizedVisualResult|null};
export function PdvSessionEvidence(props:Props){
  const [report,setReport]=useState<PilotReport|null>(null),[error,setError]=useState("");
  return <section className="dashboard-panel" aria-labelledby="pdv-session-heading">
    <h2 id="pdv-session-heading">Conferência do caixa · piloto</h2>
    <p><strong>Conferência inconclusiva.</strong> A contagem automática de produtos ainda precisa de validação nesta câmera.</p>
    <p>{props.reason==="session_open"?"Este período ainda está em andamento.":props.gapCount?`Há ${props.gapCount} intervalo(s) sem cobertura nem mesmo nos vídeos solicitados.`:"Os horários solicitados dos vídeos não comprovam que toda a compra foi capturada. Confira a gravação original e os relógios."}</p>
    {props.storedResult?<div role="status"><p>Conferência experimental processada. Resultado inconclusivo; revise os vídeos originais.</p>
      <p>{props.storedResult.metrics.frames===null?"Quantidade de imagens não informada.":`${props.storedResult.metrics.frames} imagens analisadas.`} Nenhum produto identificado por código.</p>
      <p>Custo de processamento ainda não calculado.</p></div>:null}
    {props.clips.length?<ul>{props.clips.map((c,i)=><li key={c.assetId}><a href={`/api/storage-assets/${c.assetId}?download=1`}>Baixar vídeo {i+1}</a>{" · "}<a href={`/dashboard/events/${c.eventId}`}>Ver acontecimento</a></li>)}</ul>:<p>Nenhum vídeo autorizado disponível neste período.</p>}
    <p><a href={`/api/pdv/sessions/${props.sessionId}/export`}>Exportar material para avaliação local</a> (administradores do piloto).</p>
    <label>Consultar relatório local experimental <input type="file" accept="application/json,.json" onChange={async event=>{
      setReport(null);setError("");
      const file=event.target.files?.[0];if(!file)return;
      try {if(file.size>256*1024)throw new Error();setReport(readPilotReport(await file.text(),{...props,evidenceIds:props.clips.map(c=>c.assetId)}));}
      catch {setError("Não foi possível conferir este relatório com os vídeos autorizados do período.");}
    }}/></label>
    {error?<p role="alert">{error}</p>:null}
    {report?<div role="status"><p>Relatório local experimental consultado neste navegador. Resultado inconclusivo; não altera a análise salva.</p>
      <p>{report.metrics.frames===null?"Quantidade de imagens processadas não informada.":`${report.metrics.frames} imagens processadas.`} Identificação exata de produto: não realizada.</p>
      {report.diagnostic&&(report.diagnostic.status==="matched"||report.diagnostic.status==="review")?<p>Contagem local experimental: {report.diagnostic.observedUnits} unidade(s). Registro do caixa: {report.diagnostic.registeredUnits} unidade(s). Diferença estimada: {report.diagnostic.difference}. Exige revisão humana.</p>:null}
      <p>Classes visuais prováveis não comprovam o produto do cupom. A contagem de unidades exige revisão nas imagens originais.</p></div>:null}
  </section>;
}
