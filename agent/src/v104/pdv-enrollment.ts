// Pilot-only enrollment adapter. Does not run from the frozen camera runtime.
import { getInstallationSigner } from "./signer-state.js";
import { encodeInstallationProofHeader, signInstallationHttpRequest } from "./request-proof.js";

type Site = {organizationId:string;siteId:string};
type Receipt = {scope:Site&{connectorId:string};credential:string};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function canonicalPdvOrigin(value:string) {
  const u=new URL(value);
  if(u.protocol!=="https:"||u.username||u.password||u.port||u.pathname!=="/"||u.search||u.hash||
      !["monitoria.cam","www.monitoria.cam","vip.monitoria.cam"].includes(u.hostname)) {
    throw new Error("invalid_pdv_origin");
  }
  return u.hostname==="monitoria.cam"?"https://www.monitoria.cam":u.origin;
}

export async function enrollPdvForPairedInstallation(input:{
  baseUrl:string;agentToken:string;site?:Site;expectedAgentId?:string;
  // Must be implemented by the trusted installer/host using authenticated IPC
  // into the private service identity. Never log, argv, environment or plaintext file.
  deliverToService:(receipt:Receipt)=>Promise<void>;
}, fetcher:typeof fetch=fetch) {
  const signer=getInstallationSigner();
  if(!signer||!input.agentToken||(!input.site&&!input.expectedAgentId)||
    (input.site&&(!uuid.test(input.site.organizationId)||!uuid.test(input.site.siteId)))||
    (input.expectedAgentId&&signer.agentId!==input.expectedAgentId)) {
    throw new Error("pdv_installation_not_proved");
  }
  const target=canonicalPdvOrigin(input.baseUrl)+"/api/agent/pdv-module";
  const body=JSON.stringify({action:"enroll"});
  const proof=encodeInstallationProofHeader(signInstallationHttpRequest(signer,"POST",target,body));
  const response=await fetcher(target,{method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),
    headers:{"Authorization":"Bearer "+input.agentToken,"Content-Type":"application/json",
      "x-monitoria-installation-proof":proof},body});
  if(!response.ok)throw new Error("pdv_enrollment_rejected");
  const r=await response.json() as Partial<Receipt>&{agentId?:string};
  if(!r.scope||typeof r.credential!=="string"||!/^mtp_[A-Za-z0-9_-]{43}$/.test(r.credential)||
    !uuid.test(r.scope.connectorId)||!uuid.test(r.scope.organizationId)||!uuid.test(r.scope.siteId)||
    (input.site&&(r.scope.organizationId!==input.site.organizationId||r.scope.siteId!==input.site.siteId))||
    (input.expectedAgentId&&r.agentId!==input.expectedAgentId)) {
    throw new Error("pdv_enrollment_scope_mismatch");
  }
  const receipt={scope:{connectorId:r.scope.connectorId,organizationId:r.scope.organizationId,siteId:r.scope.siteId},
    credential:r.credential};
  await input.deliverToService(receipt);
  return {connectorId:receipt.scope.connectorId,state:"waiting_configuration" as const};
}
