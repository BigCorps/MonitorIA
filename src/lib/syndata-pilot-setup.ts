import "server-only";
import { createAdminClient } from "@/src/lib/supabase/admin";

// Explicitly limited to the assisted Bom Preço installation. This flag is
// independent of capture entitlements, trial clocks and the PDV Legal flow.
export const BOM_PRECO_PDV_ORG = "f7f8a517-9101-48c6-a352-f1c9144c2d15";
export const SYNDATA_PILOT_INSTALLER = "https://github.com/BigCorps/MonitorIA-Downloads/releases/download/windows-pdv-v1.0.9-rc-c1d9ba63ffa5/MonitorIA-Agent-PDV-Pilot-Setup.exe";

export async function hasSyndataAssistedSetup(organizationId:string):Promise<boolean> {
  if (organizationId !== BOM_PRECO_PDV_ORG) return false;
  const {data,error} = await createAdminClient().from("billing_accounts")
    .select("metadata").eq("organization_id",organizationId).maybeSingle();
  return !error && data?.metadata?.syndataAssistedSetup === true;
}

export function syndataPilotDownloadUrl():string {
  // Never return a draft or accidentally use the normal/PDV Legal package.
  return process.env.MONITORIA_SYNDATA_PILOT_DOWNLOAD_URL?.trim() === SYNDATA_PILOT_INSTALLER
    ? SYNDATA_PILOT_INSTALLER : "";
}
