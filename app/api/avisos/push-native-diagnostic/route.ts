import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePushActor } from "@/src/avisos/push-auth";
import { pushAppForOrigin } from "@/src/avisos/push-config";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const Body=z.object({
 state:z.enum(["worker_missing","subscription_missing","subscribed","worker_query_failed"]),
 workerActive:z.boolean().optional(),
 workerScriptMatch:z.boolean().optional(),
 nativePermission:z.enum(["granted","denied","prompt","unknown"]).optional(),
 sdkTokenPresent:z.boolean().optional(),
 sdkSubscriptionPresent:z.boolean().optional(),
 sdkOptedIn:z.boolean().optional(),
 sdkPermission:z.boolean().optional(),
 browserPermission:z.enum(["default","granted","denied"]).optional(),
 standalone:z.boolean().optional(),
 browserFamily:z.enum(["chrome","edge","brave","opera","samsung","chromium","firefox","safari","other"]).optional(),
 platform:z.enum(["android","ios","desktop"]).optional(),
 nativeErrorName:z.enum(["AbortError","NetworkError","NotAllowedError","InvalidAccessError","InvalidStateError","Unknown"]).optional(),
 nativeReason:z.enum(["registration_limit","service_not_available","service_error","key_mismatch","network_error","permission_denied","unknown"]).optional(),
 recoveryFailure:z.enum(["push_native_service_unavailable","push_native_permission_blocked","push_native_configuration_invalid","push_native_registration_unavailable","push_worker_not_ready"]).optional(),
}).strict();
export async function POST(request:Request){
 const origin=new URL(request.url).origin;
 if(request.headers.get("origin")!==origin || request.headers.get("sec-fetch-site")==="cross-site"
  || Number(request.headers.get("content-length")||0)>600) return NextResponse.json({ok:false},{status:403});
 const app=pushAppForOrigin(origin);
 if(!app)return NextResponse.json({ok:false},{status:403});
 try{
  await requirePushActor(request);
  const parsed=Body.safeParse(await request.json().catch(()=>null));
  if(!parsed.success)return NextResponse.json({ok:false},{status:400});
  // No PII, identifiers, cookie, endpoint, token, device ID, or raw SDK payload.
  console.warn("avisos_push_native_diagnostic",{variant:app.variant,...parsed.data});
  return NextResponse.json({ok:true},{headers:{"Cache-Control":"no-store"}});
 }catch{return NextResponse.json({ok:false},{status:401});}
}

