"use server";
import { revalidatePath } from "next/cache";
import {principal} from "@/src/cloud-assisted/http";
import {notFound} from "next/navigation";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { issueLite, liteBindings, liteRouting, liteId, type LiteChannel } from "@/src/lib/android-lite";

const path="/dashboard/admin/android-lite";
export type Result={message:string; key?:string; digest?:string; id?:string};
const invalid={message:"Confira o vínculo Linux, a unidade, as câmeras autorizadas, o prazo e a porta disponível."};
export async function configureLite(_previous:Result,form:FormData):Promise<Result> {
  const actor=await principal(true);
  if(actor.response) notFound();
  const operator=actor.user;
  const db=createAdminClient();
  const action=String(form.get("action"));
  const routing=liteRouting();
  if(!routing && action!=="revoke") return {message:"Piloto desativado neste ambiente."};
  const days=Number(form.get("days"));
  if(action!=="revoke" && (!Number.isInteger(days) || days<1 || days>30)) return invalid;
  const until=new Date(Date.now()+(action==="revoke"?0:days)*86400000).toISOString();
  if(action==="create") {
    const agent_id=String(form.get("agent")??"").trim();
    const site_id=String(form.get("site")??"").trim();
    const channels=liteBindings(form);
    const port=Number(form.get("port"));
    if(!liteId.test(agent_id) || !liteId.test(site_id) || !channels.length ||
       !Number.isInteger(port) || port<21000 || port>21999) return invalid;
    const {data:agent,error}=await db.from("agents").select("organization_id")
      .eq("id",agent_id).eq("site_id",site_id).eq("platform","linux").neq("status","disabled").maybeSingle();
    if(error || !agent) return invalid;
    const secret=issueLite();
    const created=await db.from("android_lite_relays").insert({
      id:secret.id,agent_id,site_id,organization_id:agent.organization_id,channels,
      enabled:true,gateway_port:port,expires_at:until,updated_by:operator.id,token_sha256:secret.token_sha256});
    if(created.error) return invalid;
    revalidatePath(path);
    const message=routing?.routes
      ? "Acesso criado. Guarde o código agora e configure o destino desta instalação antes de usá-lo no aparelho."
      : "Acesso criado. O código só aparece nesta emissão.";
    return {message,key:secret.key,digest:secret.token_sha256,id:secret.id};
  }
  const id=String(form.get("id"));
  const rev=Number(form.get("revision"));
  if(!liteId.test(id) || !Number.isInteger(rev) || !["update","revoke"].includes(action)) return invalid;
  const {data:before}=await db.from("android_lite_relays").select("channels")
    .eq("id",id).eq("enabled",true).eq("revision",rev).maybeSingle();
  if(!before) return {message:"A configuração mudou. Atualize a página."};
  const channels=(before.channels as LiteChannel[]).map(c=>({...c,stream:Number(form.get("stream"+c.channel)??-1)}));
  if(action==="update" && !channels.every(c=>[0,1,2].includes(c.stream))) return invalid;
  const {error,data}=await db.from("android_lite_relays").update({
    ...(action==="update"?{channels,expires_at:until}:{enabled:false}),
    revision:rev+1,updated_by:operator.id,
  }).eq("id",id).eq("enabled",true).eq("revision",rev).select("id").maybeSingle();
  if(error || !data) return invalid;
  revalidatePath(path);
  return {message:action==="update"?"Canais e prazo atualizados.":"Acesso revogado. Para voltar, emita outro código."};
}
