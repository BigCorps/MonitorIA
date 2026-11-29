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
