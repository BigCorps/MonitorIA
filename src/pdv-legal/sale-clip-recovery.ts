/** Keep normal and exceptional recovery budgets distinct. Uploaded but
 * unacknowledged MP4s may be retried only through the same authenticated
 * installation and never considered ready by storage metadata alone. */
export const PDV_NORMAL_CLIP_ATTEMPTS=5;
export const PDV_UPLOADED_CLIP_ATTEMPTS=8;
export const PDV_UPLOADED_RECOVERY_WINDOW_MS=24*60*60_000;
export function pdvClipRetryDelayMs(attempts:number){
 return Math.min(10*60_000,30_000*2**Math.min(5,Math.max(0,Math.floor(attempts)-1)));
}
export function recoverableUploadedMp4(info:{size?:unknown;contentType?:unknown}|null|undefined){
 const size=Number(info?.size);
 return Number.isSafeInteger(size)&&size>=10_000&&size<=100*1024*1024&&String(info?.contentType??"").split(";")[0]==="video/mp4";
}

/** The DB returns eligible rows in preferred time order. Keep current
 * capture work ahead of the recovery class, and admit at most one old part. */
export function selectPdvRecoveryCandidates<T extends {camera_id:string;requested_end_at:string}>(
 rows:readonly T[],pdvAndroid:boolean,sessionStarts:Readonly<Record<string,string>>,oldRecoveryAllowed:boolean):T[]{
 if(!pdvAndroid)return [...rows];
 const recent=rows.filter(item=>!sessionStarts[item.camera_id]||
   Date.parse(item.requested_end_at)>=Date.parse(sessionStarts[item.camera_id]!));
 return recent.length?recent:oldRecoveryAllowed?rows.slice(0,1):[];
}

/** Opt-in cloud capture: keep the same 35-minute source window, but avoid
 * abandoning a transient failure after the normal five attempts.
 * This budget is separate from recovery of already uploaded MP4s. */
export const PDV_CLOUD_CLIP_ATTEMPTS=8;
export function pdvCloudClipRetryDelayMs(attempts:number){
 return Math.min(90_000,pdvClipRetryDelayMs(attempts));
}
export function pdvCloudClipCanRetry(attempts:number,requestedStartAt:string,now:number,sourceWindowMs:number,errorCode:string){
 const start=Date.parse(requestedStartAt);
 if(!Number.isFinite(start)||attempts>=PDV_CLOUD_CLIP_ATTEMPTS)return false;
 if(errorCode==="pdv_sale_camera_revoked"||errorCode==="pdv_sale_preview_target_invalid")return false;
 return now+pdvCloudClipRetryDelayMs(attempts)+30_000<start+sourceWindowMs;
}
