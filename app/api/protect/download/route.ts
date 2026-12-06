import { isIP } from "node:net";
import { z } from "zod";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { consumeRateLimit } from "@/src/lib/rate-limit";
import { protectGeneralEnabled, protectInstaller } from "@/src/protect/release";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const response = (data:object,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
const uuid=z.string().uuid();
const inputSchema=z.object({
  id:uuid,email:z.string().trim().email().max(254),
  attribution:z.object({
    consent:z.enum(["granted","denied","unset"]),
    utm_source:z.string().max(160).optional(),utm_medium:z.string().max(160).optional(),
    utm_campaign:z.string().max(160).optional(),utm_content:z.string().max(160).optional(),
    utm_term:z.string().max(160).optional(),fbclid:z.string().max(512).optional(),
    fbp:z.string().max(250).optional(),fbc:z.string().max(550).optional(),
  }),
});
const allowedOrigins=new Set(["https://monitoria.cam","https://www.monitoria.cam"]);
export async function POST(request:Request) {
  if(!protectGeneralEnabled()) return response({error:"not_found"},404);
  if(!allowedOrigins.has(request.headers.get("origin")||"")) return response({error:"invalid_origin"},403);
  if(!request.headers.get("content-type")?.startsWith("application/json") || Number(request.headers.get("content-length")||0)>8192) return response({error:"invalid_request"},400);
  let input;
  try {
    const raw=await request.text();
    if(raw.length>8192) return response({error:"invalid_request"},400);
    input=inputSchema.safeParse(JSON.parse(raw));
  } catch { return response({error:"invalid_request"},400); }
  if(!input.success) return response({error:"invalid_request"},400);
  const {id,email,attribution}=input.data;
  try {
    const ip=request.headers.get("x-vercel-forwarded-for")?.trim()||"";
    if(isIP(ip) && !(await consumeRateLimit({scope:"protect-download-ip",subject:ip,limit:15,windowSeconds:60})).allowed)
      return response({error:"rate_limited"},429);
    if(!(await consumeRateLimit({scope:"protect-download-email",subject:email.toLowerCase(),limit:10,windowSeconds:600})).allowed)
      return response({error:"rate_limited"},429);
    if(!(await consumeRateLimit({scope:"protect-download-global",subject:"production",limit:300,windowSeconds:60})).allowed)
      return response({error:"rate_limited"},429);
    const {data,error}=await createAdminClient().rpc("protect_record_download",{
      p_id:id,p_email:email,p_attribution:attribution,p_user_agent:request.headers.get("user-agent")?.slice(0,512)||"",
    });
    if(error||data!==id){console.warn("protect_download_record_failed",{code:error?.code||"invalid_response"});return response({error:"unavailable"},503);}
    const eventId="protect:download:"+id+":Lead";
    console.info("protect_download_recorded",{event_id:eventId,measurement_consent:attribution.consent==="granted"});
    return response({eventId,downloadPath:"/api/protect/download?ticket="+encodeURIComponent(id)});
  } catch { return response({error:"unavailable"},503); }
}
export async function GET(request:Request) {
  if(!protectGeneralEnabled()) return response({error:"not_found"},404);
  const ticket=uuid.safeParse(new URL(request.url).searchParams.get("ticket"));
  if(!ticket.success) return response({error:"invalid_ticket"},400);
  try {
    const {data,error}=await createAdminClient().rpc("protect_download_exists",{p_id:ticket.data});
    if(error) return response({error:"unavailable"},503);
    if(data!==true) return response({error:"expired_ticket"},404);
    console.info("protect_download_redirect",{event_id:"protect:download:"+ticket.data+":Lead"});
    return new Response(null,{status:303,headers:{Location:protectInstaller.url,"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
  } catch { return response({error:"unavailable"},503); }
}
