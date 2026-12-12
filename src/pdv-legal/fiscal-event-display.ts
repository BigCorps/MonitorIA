import type {PdvMonitoringSale} from "./monitoring-sales";

/** A fiscal event is sourced from the connected register. It is NOT an AI
 * observation and cannot certify that the camera saw the sale or its SKU. */
export function fiscalSaleEventDisplay(sale:PdvMonitoringSale){
 if(sale.isReversed===true)return {
  headline:"Venda estornada no PDV",
  status:"Estorno registrado",
  summary:"O sistema de caixa registra esta venda como estornada. Não existe conferência visual homologada para este cupom.",
  kind:"reversed" as const,
 };
 if(sale.registeredUnits===0&&sale.cancelledUnits>0)return {
  headline:"Venda Cancelada no PDV",
  status:"Cancelamento integral registrado no PDV",
  summary:"O PDV registrou itens cancelados e nenhuma unidade vendida. A conferência visual é independente e não comprova perda por si só.",
  kind:"cancelled" as const,
 };
 if(sale.hasPaymentRecord===false)return {
  headline:"Movimento fiscal registrado no PDV",
  status:"Pagamento não comprovado no registro",
  summary:"O caixa transmitiu o registro, mas não há confirmação de pagamento nos dados fiscais recebidos. A conferência da câmera é independente.",
  kind:"unpaid" as const,
 };
 return {
  headline:"Venda registrada no PDV",
  status:sale.hasPaymentRecord===true?"Pagamento registrado no PDV":"Registro fiscal recebido",
  summary:"Venda recebida da integração fiscal. Os movimentos da câmera ainda não comprovam quais itens foram apresentados ou entregues.",
  kind:"paid" as const,
 };
}
