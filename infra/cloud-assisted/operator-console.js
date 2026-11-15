/* Paste ONLY into the authorized Preview's DevTools after normal login+MFA.
 * Defines helpers; does not send requests automatically. No tokens/credentials. */
(() => {
  if (location.protocol !== 'https:' || !/^monitoria-[a-z0-9-]+\.vercel\.app$/.test(location.hostname)) throw Error('Authorized MonitorIA Preview required');
  const uuid = value => { if (!/^[0-9a-f-]{36}$/i.test(value)) throw Error('UUID required');return value; };
  async function send(path,body,key) {
    const response = await fetch(path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',headers:body?{'Content-Type':'application/json',...(key?{'Idempotency-Key':key}:{})}:{},...(body?{body:JSON.stringify(body)}:{})});
    const result=await response.json();if(!response.ok)throw Error('Operation denied: '+response.status+' '+String(result.error??''));return result;
  }
  const op=(id,revision,action,extra={})=>send('/api/admin/cloud-assisted/'+uuid(id),{revision,action,...extra});
  window.monitoriaCloud={
    request:(siteId,mode,key)=>send('/api/onboarding/cloud-assisted',{siteId:uuid(siteId),mode,protocol:'other'},uuid(key)),
    mine:()=>send('/api/onboarding/cloud-assisted'),
    queue:()=>send('/api/admin/cloud-assisted'),
    diagnose:(id,revision)=>op(id,revision,'diagnose'),
    qualify:(id,revision,protocol)=>op(id,revision,'qualify',{protocol}),
    prepare:async(id,revision)=>{const result=await op(id,revision,'prepare');const {pairingCode,...receipt}=result;window.prompt('Copy this short-lived code ONLY to the hidden VM pairing prompt. Do not send it in messages.',pairingCode);return receipt;},
    bind:(id,revision,agentId,cameraId)=>{
      if(!window.confirm('Confirm evidence for ALL five: isolated runtime, default-deny egress, local secrets, real protocol probe and reconnection passed.'))throw Error('Verification incomplete');
      return op(id,revision,'bind',{agentId:uuid(agentId),cameraId:uuid(cameraId),verification:{isolatedRuntime:true,defaultDenyEgress:true,localSecrets:true,protocolProbePassed:true,reconnectPassed:true}});
    },
    validate:(id,revision)=>op(id,revision,'validate'),
    retry:(id,revision)=>op(id,revision,'retry'),
    unsupported:(id,revision,reason)=>op(id,revision,'unsupported',{reason}),
  };
})();
