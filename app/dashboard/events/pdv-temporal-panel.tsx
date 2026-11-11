import {loadCurrentTemporalCards} from "@/src/pdv-legal/current-temporal-dashboard";
import styles from "./pdv-temporal-panel.module.css";

const movementLabels={
 presented:"Apresentação provável",
 bagged:"Saída ou embalagem provável",
 returned:"Devolução provável",
 occluded:"Objeto ocultado",
};
const stateLabels:Record<string,string>={
 pending:"Aguardando análise",
 leased:"Em processamento",
 done:"Análise disponível para revisão",
 exhausted:"Falha na análise · atenção técnica",
};
const providerReasons:Record<string,string>={
 incomplete_response:"Resposta incompleta da IA",
 invalid_response:"Resposta da IA sem dados válidos",
 invalid_citations:"Referências de imagem inconsistentes",
 timeout:"Prazo de análise excedido",
 provider_failed:"Falha no processamento da IA",
};
type Card=Awaited<ReturnType<typeof loadCurrentTemporalCards>>[number];
function formatReceived(value:string,timeZone:string){
 const date=new Date(value);
 if(!Number.isFinite(date.getTime()))return "Data indisponível";
 try{return new Intl.DateTimeFormat("pt-BR",{timeZone,day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"}).format(date);}
 catch{return "Data indisponível";}
}
function stateDescription(card:Card){
 if(card.state==="exhausted")return "A tentativa de interpretar as imagens não foi concluída. O vídeo enviado não é uma conferência aprovada.";
 if(card.state==="done"&&card.analysisStatus==="completed")return "A IA descreveu movimentos prováveis. A comparação com o cupom ainda exige evidências e revisão.";
 if(card.state==="done")return card.analysisReason
  ?providerReasons[card.analysisReason]??"Análise visual inconclusiva."
  :"Análise visual inconclusiva.";
 if(card.state==="leased")return "O processamento foi iniciado; ainda não existe resultado confirmado.";
 return "Vídeo recebido e aguardando processamento; nenhuma quantidade de produtos foi conferida.";
}
function reconciliationDescription(card:Card){
 const r=card.reconciliation;
 if(!r)return null;
 if(r.status==="waiting_sale")return "Aguardando os dados da venda correspondente.";
 const descriptions:Record<string,string>={
  clock_unverified:"Horário da câmera ainda não verificado.",
  coverage:"O vídeo não cobre toda a compra.",
  ambiguous:"Mais de uma venda ou sessão pode corresponder ao período.",
  quantity_semantics:"Quantidades visuais e fiscais ainda não são comparáveis.",
  sale_unfinished:"Venda incompleta ou estornada.",
  vision_unavailable:"Análise visual não disponível.",
  model_not_homologated:"O modelo visual ainda não está homologado.",
 };
 return descriptions[r.reason]??"Conferência inconclusiva — revisão necessária.";
}
export async function PdvTemporalPanel(props:{
 organizationId:string;cameraIds:readonly string[];from:string|null;to:string|null;timezone?:string;
}){
 const cards=await loadCurrentTemporalCards(props);
 if(!cards.length)return null;
 const pending=cards.filter(c=>c.state==="pending").length;
 const processing=cards.filter(c=>c.state==="leased").length;
 const exhausted=cards.filter(c=>c.state==="exhausted").length;
 const timeZone=props.timezone??"America/Sao_Paulo";
 return <details className={styles.panel} data-testid="pdv-pilot-panel">
  <summary className={styles.summary}>
   <span className={styles.heading}>
    <span className={styles.eyebrow}>PILOTO · CONFERÊNCIA DO CAIXA</span>
    <strong>Vídeos dos caixas aguardando validação</strong>
    <span className={styles.subtitle}>Registros experimentais, separados dos acontecimentos da câmera.</span>
   </span>
   <span className={styles.summaryStats}>
    <span>{cards.length} recentes</span>
    {pending>0?<span>{pending} na fila</span>:null}
    {processing>0?<span>{processing} em análise</span>:null}
    {exhausted>0?<span className={styles.problem}>{exhausted} com falha</span>:null}
   </span>
   <span className={styles.expand}>Ver detalhes</span>
  </summary>
  <div className={styles.content}>
   <p className={styles.notice}>
    Estes registros não são vendas comprovadas. O horário de recebimento é do servidor;
    a hora da captura e a associação com o cupom exigem validação independente.
    Exibindo até cinco sessões recentes autorizadas.
   </p>
   <div className={styles.records}>
    {cards.map(card=><article className={styles.record} key={card.sessionId}>
     <header className={styles.recordHeader}>
      <span className={styles.recordTitle}>
       <strong>Caixa {card.terminalId}</strong>
       <small>Recebido em {formatReceived(card.receivedAt,timeZone)} · {card.frameCount} imagens</small>
      </span>
      <span className={styles.status} data-state={card.state}>{stateLabels[card.state]??"Revisão necessária"}</span>
     </header>
     <p className={styles.description}>{stateDescription(card)}</p>
     {card.reconciliation?<p className={styles.detailMessage}>{reconciliationDescription(card)}</p>:null}
     {card.partialTrackCount!==null?<p className={styles.detailMessage}>
      {card.partialTrackCount} trajetória(s) provável(is) · {card.citedMovementCount} movimento(s) com imagens citadas.
      Isso não representa o número de produtos da compra.
     </p>:null}
     {card.diagnosticCount!==null?<p className={styles.detailMessage}>
      Contagem visual experimental: {card.diagnosticCount} unidade(s). Ainda não é uma conferência homologada.
     </p>:null}
     {card.costUsd!==null?<p className={styles.cost}>Custo reportado da IA: US$ {card.costUsd.toFixed(6)}</p>:null}
     {card.reconciliation?.registeredUnits!==null&&card.reconciliation?.registeredUnits!==undefined?<p className={styles.detailMessage}>
      Comparação experimental: {card.reconciliation.observedUnits} unidade(s) observada(s) e {card.reconciliation.registeredUnits} registrada(s). Revisão necessária.
     </p>:null}
     {card.evidenceIds.length>0?<div className={styles.evidence}>
      {card.evidenceIds.map((id,index)=><a key={id} href={`/api/pdv/temporal/sessions/${card.sessionId}/frames/${id}`} target="_blank" rel="noreferrer">Ver imagem {index+1}</a>)}
     </div>:null}
     {card.tracks.length>0?<details className={styles.tracks}><summary>Movimentos prováveis e evidências</summary>
      <ol>{card.tracks.map((track,index)=><li key={index}>Trajetória {index+1}
       <ul>{track.movements.map((movement,movementIndex)=><li key={movementIndex}>
        {movementLabels[movement.movement as keyof typeof movementLabels]}:
        {" "}{movement.evidenceIds.map((id,evidenceIndex)=><a key={id} href={`/api/pdv/temporal/sessions/${card.sessionId}/frames/${id}`} target="_blank" rel="noreferrer">Imagem {evidenceIndex+1}{" "}</a>)}
       </li>)}</ul>
      </li>)}</ol>
      <p>Movimentos sujeitos à revisão do vídeo original.</p>
     </details>:null}
    </article>)}
   </div>
  </div>
 </details>;
}
