import {loadCurrentTemporalCards} from "@/src/pdv-legal/current-temporal-dashboard";
const movementLabels={presented:"Apresentação provável",bagged:"Saída ou embalagem provável",returned:"Devolução provável",occluded:"Objeto ocultado"};
export async function PdvTemporalPanel(props:{organizationId:string;cameraIds:readonly string[];from:string|null;to:string|null}){
 const cards=await loadCurrentTemporalCards(props);if(!cards.length)return null;
 return <section className="dashboard-panel"><h2>Conferência do caixa · piloto</h2>
 {cards.map(card=><article key={card.sessionId}><h3>Caixa {card.terminalId}</h3>
 <p>{card.state==="done"?"Conferência visual experimental concluída — revisão necessária.":card.state==="exhausted"?"Conferência inconclusiva por falha de processamento.":"Conferência em andamento."}</p>
 {card.reconciliation?<p>{card.reconciliation.status==="waiting_sale"?"Aguardando informações da venda.":card.reconciliation.reason==="clock_unverified"?"Conferência inconclusiva: falta confirmar o horário das imagens.":card.reconciliation.reason==="coverage"?"Conferência inconclusiva: a sequência não cobre toda a compra.":card.reconciliation.reason==="ambiguous"?"Conferência inconclusiva: mais de uma sessão ou venda possível.":card.reconciliation.reason==="quantity_semantics"?"Conferência inconclusiva: as quantidades não são comparáveis.":card.reconciliation.reason==="sale_unfinished"?"Conferência inconclusiva: venda incompleta ou estornada.":"Conferência inconclusiva — revisão necessária."}</p>:null}
 {card.partialTrackCount!==null?<p>Trajetórias citadas na sequência: {card.partialTrackCount}. Movimentos com evidência: {card.citedMovementCount}. Esses números não representam o total de produtos da compra.</p>:null}
 {card.tracks.length?<details><summary>Conferir movimentos observados</summary><ol>{card.tracks.map((track,index)=><li key={index}>Trajetória {index+1}<ul>{track.movements.map((movement,movementIndex)=><li key={movementIndex}>{movementLabels[movement.movement as keyof typeof movementLabels]}: {movement.evidenceIds.map((id,evidenceIndex)=><a key={id} href={`/api/pdv/temporal/sessions/${card.sessionId}/frames/${id}`} target="_blank" rel="noreferrer">Imagem {evidenceIndex+1}{" "}</a>)}</li>)}</ul></li>)}</ol><p>São movimentos prováveis, sujeitos à revisão da sequência original.</p></details>:null}
 {card.reconciliation?.registeredUnits!==null&&card.reconciliation?.registeredUnits!==undefined?<p>Comparação experimental: {card.reconciliation.observedUnits} unidade(s) observada(s), {card.reconciliation.registeredUnits} registrada(s). Resultado sujeito à revisão.</p>:null}
 {card.diagnosticCount!==null?<p>Contagem visual experimental: {card.diagnosticCount} unidade(s). Confira a sequência original.</p>:null}
 <p>{card.costUsd===null?"Custo da análise ainda não confirmado.":`Custo de IA reportado: US$ ${card.costUsd.toFixed(6)}.`}</p>
 <p>{card.evidenceIds.map((id,index)=><a key={id} href={`/api/pdv/temporal/sessions/${card.sessionId}/frames/${id}`} target="_blank" rel="noreferrer">Imagem {index+1}{" "}</a>)}</p>
 <p>O resultado ainda é inconclusivo. A contagem não comprova o produto do cupom.</p></article>)}</section>;
}
