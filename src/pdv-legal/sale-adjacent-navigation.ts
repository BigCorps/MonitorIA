import type {PdvMonitoringSale} from "./monitoring-sales";
import {loadPdvMonitoringSales} from "./monitoring-sales";

const DAY_MS=86_400_000;
const MAX_WINDOW_MS=31*DAY_MS;

function compareChronological(a:Pick<PdvMonitoringSale,"key"|"receivedAt">,
  b:Pick<PdvMonitoringSale,"key"|"receivedAt">){
  return Date.parse(a.receivedAt)-Date.parse(b.receivedAt)||
    a.key.localeCompare(b.key);
}

/**
 * Cursor-like, authorized fiscal navigation within the SAME camera.
 * The loader rechecks organization membership, camera entitlement, terminal
 * authorization, visibility floor and the live integration gate on every page.
 * The navigation never scans another organization's sales or bypasses the
 * Dreams Food no-history-before-noon visibility cutoff.
 */
export function selectAdjacentPdvSales(
  current:PdvMonitoringSale,
  older:readonly PdvMonitoringSale[],
  newer:readonly PdvMonitoringSale[],
){
  const sameCamera=(candidate:PdvMonitoringSale)=>candidate.cameraId===current.cameraId;
  const previous=older.filter(candidate=>sameCamera(candidate)&&
    compareChronological(candidate,current)<0)
    .sort((a,b)=>compareChronological(b,a))[0]??null;
  const next=newer.filter(candidate=>sameCamera(candidate)&&
    compareChronological(candidate,current)>0)
    .sort(compareChronological)[0]??null;
  return {previous,next};
}

export async function loadAdjacentPdvSales(input:{
  organizationId:string;current:PdvMonitoringSale;
}){
  const {organizationId,current}=input;
  const at=Date.parse(current.receivedAt);
  const now=Date.now();
  const older=loadPdvMonitoringSales({
    organizationId,selectedCameraIds:[current.cameraId],
    fromIso:new Date(at-MAX_WINDOW_MS+1).toISOString(),
    toIso:new Date(at+1).toISOString(),
    sortDirection:"descending",
  });
  const futureTo=Math.min(now+60_000,at+MAX_WINDOW_MS);
  const newer=futureTo>at?loadPdvMonitoringSales({
    organizationId,selectedCameraIds:[current.cameraId],
    fromIso:new Date(at).toISOString(),
    toIso:new Date(futureTo).toISOString(),
    sortDirection:"ascending",
  }):Promise.resolve({connected:false,sales:[]});
  const [past,future]=await Promise.all([older,newer]);
  return selectAdjacentPdvSales(current,past.sales,future.sales);
}

export function pdvSaleDetailHref(sale:Pick<PdvMonitoringSale,"key"|"receivedAt">){
  return `/dashboard/events/pdv-sale?key=${encodeURIComponent(sale.key)}&at=${encodeURIComponent(sale.receivedAt)}`;
}
