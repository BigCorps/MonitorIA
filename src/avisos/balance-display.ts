/** Customer-facing balance uses the existing Pesquisa IA wallet.
 * Unlimited access is a legacy/homologation mode, NOT unlimited paid sends. */
export type AvisosBalanceSummary = {available:boolean;unlimited:boolean;remaining:number|null};
export function avisosBalanceDisplay(balance:AvisosBalanceSummary){
 if(!balance.available || (!balance.unlimited && balance.remaining===null)){
  return {label:"Saldo de créditos",value:"Indisponível",detail:"Não foi possível consultar os créditos agora. Nenhuma cobrança foi realizada."};
 }
 if(balance.unlimited){
  return {label:"Pesquisa IA",value:"Em homologação",detail:"Uso temporário sem desconto de interações. Isso não libera SMS ou WhatsApp gratuitos ou ilimitados."};
 }
 return {label:"Créditos disponíveis",value:Math.max(0,Math.trunc(balance.remaining??0)).toLocaleString("pt-BR"),
  detail:"Saldo compartilhado com a Pesquisa IA. Futuramente, SMS e WhatsApp usarão 1 crédito por mensagem aceita pelo serviço."};
}
