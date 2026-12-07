// Only called by trusted 24/7 host, with paths supplied by signed installer.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { enrollPdvForPairedInstallation } from "./pdv-enrollment.js";

export async function provisionPdvModule(input:{
  installRoot:string;baseUrl:string;agentToken:string;site?:{organizationId:string;siteId:string};expectedAgentId?:string;stillCurrent?:()=>boolean;
}){
  if(process.platform!=="win32")throw new Error("windows_required");
  const root=join(input.installRoot,"pdv");
  const python=join(root,"runtime","python.exe");
  const cli=join(root,"app","windows_provision_cli.py");
  return enrollPdvForPairedInstallation({...input,deliverToService:async receipt=>{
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
  }});
}
