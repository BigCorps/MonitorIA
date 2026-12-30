import { readBody } from "@/src/cloud-assisted/http";
import { z } from "zod";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { liteAuthorization, liteHost, litePayload, liteReply } from "@/src/lib/android-lite";

export const runtime = "nodejs";
const headers={"Cache-Control":"private, no-store"};
const closed=(status:number)=>Response.json({enabled:false},{status,headers});

export async function POST(req:Request) {
  const host=liteHost();
  if(!host) return closed(403);
  const identity=liteAuthorization(req.headers.get("authorization"));
  if(!identity) return closed(403);
  const n=Number(req.headers.get("content-length"));
  if(!Number.isSafeInteger(n) || n<2 || n>2048 || req.headers.has("content-encoding") ||
     req.headers.get("content-type")?.split(";")[0]!=="application/json") return closed(400);
  const request=litePayload(await readBody(req,z.unknown()).catch(()=>null));
  if(!request) return closed(400);
  try {
    const {data,error}=await createAdminClient().rpc("android_lite_lease",{...identity,...request});
    if(error) return closed(503);
    const answer=liteReply(data,host,request.p_channel);
    return answer ? Response.json(answer,{headers}) : closed(403);
  } catch { return closed(503); }
}
