/** Signed URLs must not outlive the private sequence. One-second guard covers rounding. */
export function temporalEvidenceTtl(expiresAt:string,now=Date.now()){
 const remaining=Date.parse(expiresAt)-now;if(!Number.isFinite(remaining))return 0;
 return Math.max(0,Math.min(60,Math.floor(remaining/1000)-1));
}
