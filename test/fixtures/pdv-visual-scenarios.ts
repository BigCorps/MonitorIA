import { normalizePdvLegalSale } from "../../src/pdv-legal/contract";
import type { DetectionFrame } from "../../src/pdv-legal/frame-crossings";
export const time=(ms:number)=>new Date(Date.parse("2026-10-27T12:00:00Z")+ms).toISOString();
export const zone=[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}];
export function trajectory(count=1,returned=false,uncertainty:"none"|"occluded"|"low"="none"):DetectionFrame[]{
  return Array.from({length:9},(_,i)=>({timestamp:time(i*250),objects:Array.from({length:count},(_,j)=>({trackId:"identical-"+j,
    centerX:i<2?.1:returned&&i>=6?.1:.9,centerY:.3+j*.3,confidence:uncertainty==="low"?.5:.99,occluded:uncertainty==="occluded"&&i===4}))}));
}
export function sale(quantity=1,partial=false,terminal="A"){
  return normalizePdvLegalSale({vendaId:1,lojaId:37766,terminalId:terminal,dtAbertura:time(0),dtRecebimento:time(2000),valorTotal:5,
    formaPgtos:[{}],isCancelado:partial,itens:[{quantidade:quantity,codProduto:"COUPON_ONLY"},...(partial?[{quantidade:1,isCancelado:true,codProduto:"CANCELLED"}]:[])]});
}
export const scenarios=[
  {id:1,name:"Um produto apresentado e registrado",frames:trajectory(),sales:[sale()],expected:"matched"},
  {id:2,name:"Dois produtos iguais",frames:trajectory(2),sales:[sale(2)],expected:"matched"},
  {id:3,name:"Produto devolvido",frames:trajectory(2).map((f,i)=>({...f,objects:f.objects.map((o,j)=>j===0&&i>=6?{...o,centerX:.1}:o)})),sales:[sale(1,true)],expected:"matched"},
  {id:4,name:"Produto ocultado temporariamente",frames:trajectory(1,false,"occluded"),sales:[sale()],expected:"inconclusive"},
  {id:5,name:"Cliente que abandona o caixa",frames:trajectory(),sales:[],expected:"waiting_sale"},
  {id:6,name:"Venda que chega atrasada pela API",frames:trajectory(),sales:[sale()],expected:"matched"},
  {id:7,name:"Cancelamento parcial",frames:trajectory(),sales:[sale(1,true)],expected:"matched"},
  {id:8,name:"Venda de outro terminal próximo no horário",frames:trajectory(),sales:[sale(1,false,"B")],expected:"waiting_sale"},
  {id:9,name:"Dois movimentos simultâneos",frames:trajectory(2),sales:[sale(2)],expected:"matched"},
  {id:10,name:"Produto não identificável visualmente",frames:trajectory(1,false,"low"),sales:[sale()],expected:"inconclusive"},
] as const;
