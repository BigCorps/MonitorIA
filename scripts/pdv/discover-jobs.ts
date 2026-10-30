import {createClient} from "@supabase/supabase-js";
import {discoverVisualJob} from "../../src/pdv-legal/visual-discovery";
import {makeVisualCalibration} from "../../src/pdv-legal/visual-calibration";
async function main(){
 const env=process.env;
 if(env.PDV_VISUAL_DISCOVERY_ENABLED!=="true"){process.stdout.write('{"status":"idle"}\n');return;}
 const org=env.PDV_LEGAL_PILOT_ORGANIZATION_ID??"",url=env.NEXT_PUBLIC_SUPABASE_URL??"",key=env.SUPABASE_SERVICE_ROLE_KEY??"";
 if(!url||new URL(url).protocol!=="https:"||!key||env.PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED!=="true"||env.PDV_LEGAL_INTEGRATION_SCOPE_VERIFIED!=="true"||env.PDV_LEGAL_PILOT_CONFIG_ENABLED!=="true")throw new Error();
 const signal=AbortSignal.timeout(18000);
 const admin=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:(input,init)=>fetch(input,{...init,signal})}});
 const rpc=async(name:string,args:Record<string,unknown>)=>{const r=await admin.rpc(name,args);return {data:r.data,error:r.error};};
 const calibration=makeVisualCalibration(rpc,org);
 const result=await discoverVisualJob({enabled:true,organizationId:org,authorizationReference:env.PDV_LEGAL_AUTHORIZATION_REFERENCE??"",terminalInventory:env.PDV_LEGAL_VERIFIED_TERMINALS_JSON,admin,rpc,signal,loadCalibration:calibration.load});
 process.stdout.write(JSON.stringify({status:result.status==="queued"?"recorded":result.status==="unavailable"?"unavailable":"idle"})+"\n");
}
main().catch(()=>{process.stdout.write('{"status":"unavailable"}\n');});
