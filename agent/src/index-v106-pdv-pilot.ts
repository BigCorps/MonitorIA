import {configurePdvPilotEnvironment,pdvPilotPackageInfo,pdvPilotReadiness,installPdvPilotStatus} from "./integrations/pilot-package.js";
configurePdvPilotEnvironment(process.env);
const command=(process.argv[2]??"status").toLowerCase();
if(command==="pdv-pilot-info"){
 console.log(JSON.stringify(pdvPilotPackageInfo(process.env)));
}else if(command==="pdv-pilot-readiness"){
 try{const {callAgent}=await import("./ipc-client.js");const result=pdvPilotReadiness(await callAgent("status"));console.log(JSON.stringify(result));process.exitCode=result.status==="blocked"?2:0;}
 catch{console.log(JSON.stringify({contractVersion:1,variant:"pdv-diagnostic-pilot",status:"service_unavailable",endToEndReady:false,productionReconciliationReady:false}));process.exitCode=2;}
}else{
 // Dynamic import is required: flags must exist before any runtime starts.
 const {AgentService}=await import("./service.js");installPdvPilotStatus(AgentService,process.env);
 await import("./index-v106.js");
}
