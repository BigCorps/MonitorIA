/** Worker-only bindings. A credential is resolved in memory for one authorized
 * site and exact revision. Never accept an origin or a bearer from the APK. */
import {createTouchPayClient} from "./touchpay-client";
import {parseLinvixDaily} from "./linvix-daily";
import type {dailyVisitWorker} from "./visit-daily-review";

type Reader=Parameters<ReturnType<typeof dailyVisitWorker>>[0]["reader"];
type Secret=Readonly<{connectionId:string; revision:string; siteId:string; bearer:string}>;
type Resolve=(connectionId:string, revision:string, siteId:string)=>Promise<Secret|null>;

export function touchPayDayReader(resolve:Resolve, request:typeof fetch=fetch):Reader {
  return {kind:"touchpay", async open(connectionId,revision,siteId,current?:()=>Promise<boolean>) {
    if (![connectionId,revision,siteId].every(x=>typeof x==="string" && x.length && x.trim()===x))
      throw Error("visit_source_mismatch");
    const secret=await resolve(connectionId,revision,siteId);
    if(!secret||secret.connectionId!==connectionId||secret.revision!==revision||secret.siteId!==siteId)
      throw Error("visit_source_mismatch");
    const client=createTouchPayClient(secret.bearer,request);
    // Keep the machine identity from the authenticated response, independently
    // of the point object passed to the worker. IDs can repeat across accounts.
    let points:ReadonlyArray<{id:number;machineBoxId:number|null}>=[];
    return {
      connectionId,revision,
      async listPointsOfSale() {
        points=[];
        const list=await client.listPointsOfSale();
        points=list.map(({id,machineBoxId})=>({id,machineBoxId}));
        return list;
      },
      async auditDay(pointId:number,day:string) {
        const captured=points;
        const box=captured.find(p=>p.id===pointId)?.machineBoxId;
        if(!box || captured.filter(p=>p.machineBoxId===box).length!==1)
          throw Error("visit_source_mismatch");
        const audit=await client.auditDay(pointId,day,current);
        if(points!==captured)throw Error("visit_source_mismatch");
        return {...audit,readScope:{connectionId,revision,siteId,machineBoxId:box}};
      },
    };
  }};
}

export function linvixDayReader(readWorkbook:(day:string, siteId:string)=>Promise<Buffer>):Reader {
  return {kind:"linvix", readWorkbook, parseLinvixDaily};
}
