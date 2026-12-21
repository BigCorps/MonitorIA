import { createAdminClient } from "@/src/lib/supabase/admin";
import { searchEventTimeline } from "@/src/lib/event-timeline-data";
import { loadPdvMonitoringSales, type PdvMonitoringSale } from "./monitoring-sales";
import { matchPdvSalesByTime } from "./monitoring-match";

export type PdvLinkedSaleDetails = Readonly<{
  sale:PdvMonitoringSale;
  items:readonly Readonly<{
    reference:string|null; productCode:string|null; productName:string|null;
    quantity:number; cancelled:boolean;
  }>[];
}>;

/**
 * Venda próxima ao acontecimento apenas quando a busca ampla comprova
 * correspondência única nos dois sentidos. Não afirma diferença de itens.
 * Esse carregamento não é executado em organizações sem integração ativa.
 */
export async function loadPdvEventSaleDetails(input:Readonly<{
  organizationId:string; cameraId:string;
  eventId:string; startedAt:string; endedAt:string;
}>):Promise<PdvLinkedSaleDetails|null>{
  if(process.env.PDV_LEGAL_CLOCK_CALIBRATED!=="true" ||
     process.env.PDV_LEGAL_MONITORING_ENABLED!=="true")return null;
  const start=Date.parse(input.startedAt),end=Date.parse(input.endedAt);
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<start)return null;
  const from=new Date(start-20*60000).toISOString();
  const to=new Date(end+20*60000).toISOString();
  const snapshot=await loadPdvMonitoringSales({
    organizationId:input.organizationId,historicalEvidence:true,
    selectedCameraIds:[input.cameraId],
    fromIso:from,toIso:to,
  });
  if(!snapshot.connected||!snapshot.sales.length||snapshot.sales.length>=50)return null;
  const timeline=await searchEventTimeline(input.organizationId,{
    from,to,cameraIds:[input.cameraId],limit:200,offset:0,
  });
  if(timeline.total>=200)return null;
  const links=matchPdvSalesByTime(timeline.rows.map(e=>({
    id:e.id,cameraId:e.cameraId,startedAt:e.startedAt,endedAt:e.endedAt,
  })),snapshot.sales,true);
  const match=links.find(m=>m.eventId===input.eventId);
  const sale=snapshot.sales.find(s=>s.key===match?.saleKey);
  if(!sale)return null;
  // Chave gerada apenas do backend, nunca aceitar filial/cupom da URL.
  const fields=sale.key.split(":").map(decodeURIComponent);
  if(fields.length!==4||fields[0]!==input.organizationId||
     fields[1]!==sale.branchCode||fields[2]!==sale.terminalId)return null;
  const {data,error}=await createAdminClient()
    .from("pdv_legal_sale_items")
    .select("product_code,product_name,sale_reference,quantity,is_cancelled")
    .eq("organization_id",input.organizationId)
    .eq("branch_code",sale.branchCode)
    .eq("terminal_id",sale.terminalId)
    .eq("sale_id",fields[3])
    .order("line_position",{ascending:true})
    .limit(250);
  if(error||!data||data.length>=250)return null;
  return {
    sale,
    items:data.map(row=>({
      reference:typeof row.sale_reference==="string"?row.sale_reference:null,
      productCode:typeof row.product_code==="string"?row.product_code:null,
      productName:typeof row.product_name==="string"?row.product_name:null,
      quantity:Number(row.quantity),
      cancelled:row.is_cancelled===true,
    })),
  };
}
