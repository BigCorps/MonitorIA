// Isolated fixed synthetic prefix, disjoint from all old probe and customer keys.
export const CONDITIONAL_PATH="/api/internal/phase2d-s3-conditional";
export const CONDITIONAL_ORIGIN="https://monitoria.cam";
export const CONDITIONAL_STORAGE_ORIGIN="https://xwejfayeackbrilipgrj.storage.supabase.co";
export const CONDITIONAL_BASE="/storage/v1/s3";
export const CONDITIONAL_BUCKET="audit-synthetic";
export const CONDITIONAL_RUN=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}-[0-9]{13}$/;
export const CONDITIONAL_PREFIX="phase2d-if-match-proof-v1";
export function conditionalSyntheticKey(run:string){
 if(!CONDITIONAL_RUN.test(run))throw Error("invalid_synthetic_run");
 return CONDITIONAL_PREFIX+"/"+run+"/fixture.mp4";
}
export function conditionalSigningMessage(time:string,requestId:string,digest:string){
 return ["monitoria-2d-s3-conditional-v1","POST",CONDITIONAL_PATH,time,requestId,digest].join("\n");
}
