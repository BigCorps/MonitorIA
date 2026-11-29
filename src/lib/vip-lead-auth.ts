import { getSalesTrialInvite } from "@/src/lib/sales-trial";
import { normalizeSalesTrialToken } from "@/src/trial/sales-token";

export async function vipLeadAuthOrigin(next: string, marker: string | null) {
  if (marker !== "vip" || !next.startsWith("/lead/")) return undefined;
  const token = normalizeSalesTrialToken(next.slice("/lead/".length));
  if (!token || next !== `/lead/${token}`) return undefined;
  const invite = await getSalesTrialInvite(token);
  return invite?.vipProjectId ? "https://vip.monitoria.cam" : undefined;
}
