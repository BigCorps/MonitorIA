"use server";

import { principal } from "@/src/cloud-assisted/http";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { revalidatePath } from "next/cache";

export type ApprovalState={status:"idle"|"saved"|"error";message:string};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function approveOfficialCheckout(_previous:ApprovalState,form:FormData):Promise<ApprovalState>{
  const fail=(message:string):ApprovalState=>({status:"error",message});
  const actor=await principal(true);
  if(actor.response)return fail("Acesso não autorizado.");
  const organization=String(form.get("organizationId")??"");
  const [site,camera,zone]=String(form.get("target")??"").split(":");
  const branch=String(form.get("branch")??"").trim();
  const reference=String(form.get("reference")??"").trim();
  if(!uuid.test(organization)||![site,camera,zone].every(x=>uuid.test(x??""))||
     !/^[1-9]\d{0,9}$/.test(branch)||reference.length<8||reference.length>250||
     form.get("authorized")!=="yes")return fail("Informe a filial, a zona do caixa e a referência da autorização.");
  if(organization===process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID&&branch===process.env.PDV_LEGAL_PILOT_BRANCH_CODE)
    return fail("A filial original usa a integração existente.");
  try{
    const admin=createAdminClient();
    const result=await admin.rpc("approve_pdv_official_single_checkout",{
      p_org:organization,p_branch:branch,p_site:site,p_camera:camera,p_zone:zone,
      p_reference:reference,p_actor:actor.user.id,
    });
    if(result.error||result.data!==true)return fail("Não foi possível autorizar. Confira se a câmera, zona e filial estão disponíveis e se a leitura fiscal está liberada.");
    revalidatePath("/internal/pdv-legal");
    return {status:"saved",message:"Filial autorizada. O administrador da empresa pode validar seu token em Integrações."};
  }catch{return fail("Não foi possível salvar a autorização.");}
}
