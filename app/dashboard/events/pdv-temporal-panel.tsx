import {loadCurrentTemporalCards} from "@/src/pdv-legal/current-temporal-dashboard";
export async function PdvTemporalPanel(props:{organizationId:string;cameraIds:readonly string[];from:string|null;to:string|null}){
 const cards=await loadCurrentTemporalCards(props);if(!cards.length)return null;
 return <section className="dashboard-panel"><h2>Conferência do caixa · piloto</h2>
 {cards.map(card=><article key={card.sessionId}><h3>Caixa {card.terminalId}</h3>
 <p>{card.state==="done"?"Conferência visual experimental concluída — revisão necessária.":card.state==="exhausted"?"Conferência inconclusiva por falha de processamento.":"Conferência em andamento."}</p>
 {card.diagnosticCount!==null?<p>Contagem visual experimental: {card.diagnosticCount} unidade(s). Confira a sequência original.</p>:null}
 <p>{card.costUsd===null?"Custo da análise ainda não confirmado.":`Custo de IA reportado: US$ ${card.costUsd.toFixed(6)}.`}</p>
 <p>{card.evidenceIds.map((id,index)=><a key={id} href={`/api/pdv/temporal/sessions/${card.sessionId}/frames/${id}`} target="_blank" rel="noreferrer">Imagem {index+1}{" "}</a>)}</p>
 <p>O resultado ainda é inconclusivo. A contagem não comprova o produto do cupom.</p></article>)}</section>;
}
