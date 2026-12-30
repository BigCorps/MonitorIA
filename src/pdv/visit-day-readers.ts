/** Worker-only bindings. A credential is resolved in memory for one authorized
 * site and exact revision. Never accept an origin or a bearer from the APK. */
import {createTouchPayClient} from "./touchpay-client";
import {parseLinvixDaily} from "./linvix-daily";
import type {dailyVisitWorker} from "./visit-daily-review";

type Reader=Parameters<ReturnType<typeof dailyVisitWorker>>[0]["reader"];
type Secret=Readonly<{connectionId:string; revision:string; siteId:string; bearer:string}>;
type Resolve=(connectionId:string, revision:string, siteId:string)=>Promise<Secret|null>;

export function touchPayDayReader(resolve:Resolve, request:typeof fetch=fetch):Reader {
  return {kind:"touchpay", async open(connectionId,revision,siteId) {
    const secret=await resolve(connectionId,revision,siteId);
    if(!secret||secret.connectionId!==connectionId||secret.revision!==revision||secret.siteId!==siteId)
      throw Error("visit_source_mismatch");
    return {connectionId,revision,...createTouchPayClient(secret.bearer,request)};
  }};
}

export function linvixDayReader(readWorkbook:(day:string, siteId:string)=>Promise<Buffer>):Reader {
  return {kind:"linvix", readWorkbook, parseLinvixDaily};
}
