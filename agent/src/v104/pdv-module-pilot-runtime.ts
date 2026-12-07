// Imported only by the separate Windows 24/7 PDV pilot entrypoint.
import { AgentService } from "../service.js";
import { dirname, join } from "node:path";
import { access } from "node:fs/promises";
import { provisionPdvModule } from "./pdv-windows-bridge.js";
import { getInstallationSigner } from "./signer-state.js";

const MARK=Symbol.for("monitoria.pdv-module-pilot");
const RETRY_MS=5*60_000;
export function installPdvModulePilot(){
  if(process.platform!=="win32"||process.argv[2]?.toLowerCase()!=="service")return;
  const proto=AgentService.prototype as any;
  if(proto[MARK])return;
  const start=proto.start;
  if(typeof start!=="function")throw new Error("missing_pilot_baseline");
  proto[MARK]=true;
  proto.start=async function(...args:any[]){
    const result=await start.apply(this,args);
    if(this.shuttingDown||this.__pdvModuleTimer)return result;
    let busy=false,complete:string|undefined;
    const tick=async()=>{
      const cfg=this.config,token=this.token,signer=getInstallationSigner();
      if(busy||this.shuttingDown||this.unauthorized||!this.__v104Enrolled||
        !cfg||!token||signer?.agentId!==cfg.agentId||complete===cfg.agentId)return;
      busy=true;
      try{
        // Paths originate exclusively from the installed executable location,
        // never from server settings or a client-supplied command.
        const installRoot=dirname(process.execPath);
        await access(join(installRoot,"pdv","runtime","python.exe"));
        await provisionPdvModule({installRoot,baseUrl:cfg.apiBaseUrl,agentToken:token,
          expectedAgentId:cfg.agentId,
          stillCurrent:()=>!this.shuttingDown&&this.config===cfg&&this.token===token&&getInstallationSigner()?.agentId===cfg.agentId});
        if(this.config===cfg&&this.token===token)complete=cfg.agentId;
      }catch{/* PDV is optional. Never interrupt the camera runtime or log secrets. */}
      finally{busy=false;}
    };
    const timer=setInterval(()=>void tick(),RETRY_MS);
    this.__pdvModuleTimer=timer;
    this.timers.push(timer);
    void tick();
    return result;
  };
}
