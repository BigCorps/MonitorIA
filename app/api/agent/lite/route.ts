import { readBody } from "@/src/cloud-assisted/http";
import { z } from "zod";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { liteAuthorization, liteDestination, liteRouting, litePayload, liteReply } from "@/src/lib/android-lite";

export const runtime = "nodejs";
const headers={"Cache-Control":"private, no-store"};
const closed=(status:number)=>Response.json({enabled:false},{status,headers});

export async function POST(req:Request) {
  const identity=liteAuthorization(req.headers.get("authorization"));
  if(!identity) return closed(403);
  const destination=liteDestination(liteRouting(),identity.p_id);
  if(!destination) return closed(403);
  const n=Number(req.headers.get("content-length"));
  if(!Number.isSafeInteger(n) || n<2 || n>2048 || req.headers.has("content-encoding") ||
     req.headers.get("content-type")?.split(";")[0]!=="application/json") return closed(400);
  const request=litePayload(await readBody(req,z.unknown()).catch(()=>null));
  if(!request) return closed(400);
  try {
    const {data,error}=await createAdminClient().rpc("android_lite_lease",{...identity,...request});
    if(error) return closed(503);
    // Only the authenticated lease supplies the actual port. Pin both the
    // phone and gateway authorizations to the same immutable relay port.
    if(destination.port!==null && data?.port!==destination.port) return closed(403);
    const answer=liteReply(data,destination.host,request.p_channel);
    return answer ? Response.json(answer,{headers}) : closed(403);
  } catch { return closed(503); }
}
