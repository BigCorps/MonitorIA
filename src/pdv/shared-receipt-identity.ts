/** Versioned receipt identity at the shared PDV boundary.
 * A supported shape does not grant capture/ingestion or imply Agent support.
 * Provider-specific transport stays in its adapter. Unknown providers fail closed. */
export type SharedReceiptProvider="syndata"|"mini_marketing";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const numeric=/^[1-9]\d{0,9}$/;
const miniIdentifier=/^[A-Za-z0-9_-]+$/;
export function isSharedReceiptProvider(value:unknown):value is SharedReceiptProvider{
 return value==="syndata"||value==="mini_marketing";
}
export function validReceiptSaleId(provider:SharedReceiptProvider,id:string){
 return provider==="syndata"?/^\d{1,120}$/.test(id):/^[0-9a-f]{64}$/.test(id);
}
export function validReceiptBinding(provider:SharedReceiptProvider,branch:string,terminal:string){
 if(provider==="syndata")return numeric.test(branch)&&numeric.test(terminal);
 return branch.length>=1&&branch.length<=30&&terminal.length>=1&&terminal.length<=60&&
  miniIdentifier.test(branch)&&miniIdentifier.test(terminal);
}
export function parseSharedReceiptKey(key:string){
 try{
  const segments=key.split(":").map(decodeURIComponent);
  if(segments.length!==3)return null;
  const [provider,moduleId,saleId]=segments;
  if(!isSharedReceiptProvider(provider)||!moduleId||!uuid.test(moduleId)||!saleId||!validReceiptSaleId(provider,saleId))return null;
  return {provider,moduleId,saleId};
 }catch{return null;}
}
