import { createHmac } from "node:crypto";
import { assertSameOrigin, PushAccessError, type PushActor } from "./push-server";
import { pushAppForOrigin, type PushApp } from "./push-config";

type Binding = {
  id: string; origin: string; app_id: string; subscription_id: string;
  external_alias: string; user_id: string; organization_id: string;
};
type Actor = PushActor;
type Dependencies = {
  env: Record<string,string|undefined>;
  actor: (req: Request) => Promise<Actor>;
  binding: (actor: Actor, app: PushApp, bindingId: string) => Promise<Binding|null>;
  claim: (subject: string) => Promise<boolean>;
  fetchProvider?: typeof fetch;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const headers = { "Cache-Control":"private, no-store", "X-Content-Type-Options":"nosniff", "Vary":"Cookie, Origin" };
const json = (value: unknown, status=200) => Response.json(value,{status,headers});
function idempotencyKey(secret: string, appId: string, bindingId: string, date: string) {
  const bytes=Buffer.from(createHmac("sha256",secret)
    .update(JSON.stringify(["monitoria-vip-single-test-v1",appId,bindingId,date]))
    .digest().subarray(0,16));
  bytes[6]=(bytes[6]&0x0f)|0x40;
  bytes[8]=(bytes[8]&0x3f)|0x80;
  const hex=bytes.toString("hex");
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
}

/** One verified VIP browser only, exact binding allowlist, one attempt per UTC day.
 * Does not unlock the separate Avisos dispatcher, nor spend Pesquisa IA credits.
 * GET never sends. POST requires a fresh authenticated same-origin user gesture. */
export function createVipPushTestHandlers(deps: Dependencies) {
  const provider = deps.fetchProvider ?? fetch;
  async function scope(request: Request, writing: boolean) {
    if(writing) assertSameOrigin(request);
    const origin=new URL(request.url).origin, app=pushAppForOrigin(origin);
    // Deliberately not available for Standard nor generic production accounts.
    if(app?.variant!=="vip") throw new PushAccessError(404,"not_available");
    const bindingId=deps.env.MONITORIA_AVISOS_TEST_PUSH_BINDING_ID;
    const key=deps.env.ONESIGNAL_VIP_REST_API_KEY;
    const signingSecret=deps.env.MONITORIA_PUSH_IDENTITY_SECRET;
    if(!bindingId || !uuid.test(bindingId) || !key || !signingSecret || signingSecret.length<32)
      throw new PushAccessError(404,"not_available");
    const actor=await deps.actor(request);
    const binding=await deps.binding(actor,app,bindingId);
    if(!binding || binding.id!==bindingId || binding.user_id!==actor.userId ||
      binding.organization_id!==actor.organizationId || binding.origin!==app.origin ||
      binding.app_id!==app.appId || !uuid.test(binding.subscription_id))
      throw new PushAccessError(404,"not_available");
    return {app,binding,key,signingSecret};
  }
  function fail(error:unknown) {
    if(error instanceof PushAccessError) return json({ok:false,error:error.code},error.status);
    console.warn("avisos_vip_test_unavailable", { category: "provider_or_rate_limit" });
    return json({ok:false,error:"temporarily_unavailable"},503);
  }
  return {
    GET: async (request:Request) => {
      try { await scope(request,false); return json({available:true}); }
      catch { return json({available:false}); }
    },
    POST: async (request:Request) => {
      try {
        // Empty JSON (or empty) only. Never accept arbitrary recipients/message.
        if(Number(request.headers.get("content-length")||0)>8) throw new PushAccessError(400,"invalid_request");
        if((await request.text()).length>8) throw new PushAccessError(400,"invalid_request");
        const {app,binding,key,signingSecret}=await scope(request,true);
        const today=new Date().toISOString().slice(0,10);
        // Atomic, persistent token bucket: at most one provider request per day.
        const allowed=await deps.claim("vip-single-push-test:"+binding.id+":"+today);
        if(!allowed) throw new PushAccessError(429,"test_already_requested");
        const checked=await provider(
          "https://api.onesignal.com/apps/"+app.appId+"/users/by/external_id/"+encodeURIComponent(binding.external_alias),{
            method:"GET",redirect:"error",cache:"no-store",
            headers:{Authorization:"Key "+key,Accept:"application/json"},
            signal:AbortSignal.timeout(4500)
          });
        if(!checked.ok) throw new PushAccessError(503,"provider_unavailable");
        const user=await checked.json() as {
          identity?:{external_id?:string};
          subscriptions?:Array<{id?:string;enabled?:boolean;type?:string}>
        };
        const remote=user.subscriptions?.find(s=>s.id===binding.subscription_id);
        if(user.identity?.external_id!==binding.external_alias || !remote || remote.enabled!==true ||
          !["ChromePush","FirefoxPush","SafariPush","SafariLegacyPush"].includes(remote.type||""))
          throw new PushAccessError(409,"subscription_not_active");

        const response=await provider("https://api.onesignal.com/notifications",{
          method:"POST",redirect:"error",cache:"no-store",
          headers:{Authorization:"Key "+key,"Content-Type":"application/json"},
          signal:AbortSignal.timeout(7000),
          body:JSON.stringify({
            app_id:app.appId,target_channel:"push",
            include_subscription_ids:[binding.subscription_id],
            idempotency_key:idempotencyKey(signingSecret,app.appId,binding.id,today),
            name:"MonitorIA VIP - teste individual",
            headings:{pt:"MonitorIA · teste de notificações",en:"MonitorIA test notification"},
            contents:{pt:"Seu aparelho está pronto para receber avisos. Este é apenas um teste.",en:"Your device is ready to receive alerts. This is only a test."},
            web_url:app.origin+"/dashboard/avisos"
          })
        });
        if(!response.ok) throw new PushAccessError(503,"provider_unavailable");
        const receipt=await response.json() as {id?:string;recipients?:number;errors?:unknown};
        if(typeof receipt.id!=="string" || !receipt.id || !(Number(receipt.recipients)>0))
          throw new PushAccessError(503,"provider_not_accepted");
        console.info("avisos_vip_single_test_accepted",{ variant:"vip",recipients:1 });
        return json({ok:true,accepted:true,deliveryConfirmed:false});
      } catch(error){ return fail(error); }
    }
  };
}
