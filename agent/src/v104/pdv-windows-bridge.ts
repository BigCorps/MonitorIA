// Only called by trusted 24/7 host, with paths supplied by signed installer.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { access } from "node:fs/promises";
import { enrollPdvForPairedInstallation } from "./pdv-enrollment.js";

async function serviceCommand(args:string[], accepted:number[]=[0]){
  const systemRoot=process.env.SystemRoot;
  if(!systemRoot||!/^[A-Za-z]:\\\\[^\\r\\n]+$/.test(systemRoot))throw new Error("pdv_system_root_missing");
  const exe=join(systemRoot,"System32","sc.exe");
  await new Promise<void>((resolve,reject)=>{
    const p=spawn(exe,args,{windowsHide:true,shell:false,stdio:"ignore",timeout:20000});
    p.once("error",()=>reject(new Error("pdv_service_command_failed")));
    p.once("exit",code=>code!==null&&accepted.includes(code)?resolve():reject(new Error("pdv_service_command_failed")));
  });
}

export async function provisionPdvModule(input:{
  installRoot:string;baseUrl:string;agentToken:string;site?:{organizationId:string;siteId:string};expectedAgentId?:string;stillCurrent?:()=>boolean;
}){
  if(process.platform!=="win32")throw new Error("windows_required");
  const root=join(input.installRoot,"pdv");
  const python=join(root,"runtime","python.exe");
  const cli=join(root,"app","windows_provision_cli.py");
  return enrollPdvForPairedInstallation({...input,deliverToService:async receipt=>{
    if(input.stillCurrent&&!input.stillCurrent())throw new Error("pdv_agent_changed");
    await access(join(root,"monitoria-pdv-service.exe"));
    // Start only after the backend issued this installation's scoped receipt.
    await serviceCommand(["config","MonitorIAPdvPilot","start=","demand"]);
    await serviceCommand(["start","MonitorIAPdvPilot"],[0,1056]);
    if(input.stillCurrent&&!input.stillCurrent())throw new Error("pdv_agent_changed");
    await new Promise<void>((resolve,reject)=>{
      const child=spawn(python,["-E","-s",cli,"enroll"],{
        cwd:root,windowsHide:true,shell:false,stdio:["pipe","ignore","ignore"],timeout:15000,
      });
      child.once("error",()=>reject(new Error("pdv_handoff_unavailable")));
      child.once("exit",code=>code===0?resolve():reject(new Error("pdv_handoff_failed")));
      child.stdin.on("error",()=>reject(new Error("pdv_handoff_failed")));
      child.stdin.end(JSON.stringify(receipt));
    });
    if(input.stillCurrent&&!input.stillCurrent())throw new Error("pdv_agent_changed");
    await serviceCommand(["config","MonitorIAPdvPilot","start=","delayed-auto"]);
  }});
}
