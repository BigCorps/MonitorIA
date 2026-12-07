import "server-only";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {projectModuleSale,type ModuleSale} from "./pdv-module-sales";

export async function loadRecentModuleSales(input:{organizationId:string;cameraIds:string[];from:string|null;to:string|null}):Promise<{sales:ModuleSale[];limited:boolean}>{
  const empty={sales:[],limited:false};
  if(process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED!=="true"||!input.cameraIds.length||input.cameraIds.length>500||!input.from||!input.to)return empty;
  try{
    const {data,error}=await createAdminClient().rpc("agent_pdv_recent_sales",{
      p_org:input.organizationId,p_cameras:input.cameraIds,p_from:input.from,p_to:input.to
    });
    if(error||!Array.isArray(data)||data.length>51)return empty;
    const sales=data.slice(0,50).flatMap(row=>{
      if(!row?.scope||!row?.row||!row?.binding)return [];
      const sale=projectModuleSale(row.scope,row.row,[row.binding]);
      return sale&&input.cameraIds.includes(sale.cameraId)?[sale]:[];
    });
    return {sales,limited:data.length>50};
  }catch{return empty;}
}
