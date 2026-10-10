import test from "node:test";
import assert from "node:assert/strict";
import { resolveHybridRolloutV3 } from "../src/assistant/hybrid-search-v3";
test('automatic rollout checks canonical eligibility instead of static UUIDs; OFF makes no calls',async()=>{
 const on={MONITORIA_ASSISTANT_HYBRID_V3_ENABLED:'true',MONITORIA_ASSISTANT_HYBRID_V3_ROLLOUT:'automatic'};
 let calls=0;
 const rpc=async(name:string,args:Record<string,unknown>)=>{assert.equal(name,'assistant_hybrid_rollout_v3');assert.equal(args.p_organization_id,'new-org');calls++;return{data:true,error:null};};
 assert.equal(await resolveHybridRolloutV3('new-org',rpc,{}),false);assert.equal(calls,0);
 assert.equal(await resolveHybridRolloutV3('new-org',rpc,on),true);assert.equal(calls,1);
 assert.equal(await resolveHybridRolloutV3('new-org',async()=>({data:false,error:null}),on),false);
 assert.equal(await resolveHybridRolloutV3('new-org',async()=>({data:null,error:{code:'PGRST202'}}),on),false);
 for(const response of [{data:null,error:{code:'42501'}},{data:{enabled:true},error:null}])await assert.rejects(resolveHybridRolloutV3('new-org',async()=>response,on));
});
