/** Presentation-only authorization. Capture, billing, pairing, membership and
 * every operational API keep their existing authorization/entitlement checks.
 * The flag is written exclusively by the authorized commercial administrator.
 */
export type ManagedAssistedState = "waiting_connection" | "trial_active" | "awaiting_payment";
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const record=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==="object"&&!Array.isArray(x);

export function managedAssistedSetupState(metadata:unknown, accountStatus:unknown):ManagedAssistedState|null{
 if(accountStatus!=="active"||!record(metadata)||metadata.managedOperationalDashboard!==true||
    metadata.source!=="managed_monthly"||!record(metadata.managedMonthly)||!record(metadata.managedAssistedSetup))return null;
 const m=metadata.managedMonthly,a=metadata.managedAssistedSetup;
 if(m.version!==1||!Number.isSafeInteger(m.monthlyAmountCents)||Number(m.monthlyAmountCents)<=0||
    !Number.isSafeInteger(m.cameraCount)||Number(m.cameraCount)<=0||
    !Number.isSafeInteger(m.siteCount)||Number(m.siteCount)<=0||Number(m.siteCount)>Number(m.cameraCount)||
    metadata.max_cameras!==m.cameraCount||
    !Array.isArray(m.cameraIds)||m.cameraIds.length!==m.cameraCount||
    !m.cameraIds.every(id=>typeof id==="string"&&uuid.test(id))||
    new Set(m.cameraIds.map(id=>String(id).toLowerCase())).size!==m.cameraIds.length||
    a.version!==1||a.enabled!==true||a.trialHours!==24)return null;
 if(a.state==="waiting_connection"||a.state==="trial_active"||a.state==="awaiting_payment")return a.state;
 return null;
}
