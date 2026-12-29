import "server-only";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { createClient } from "@/src/lib/supabase/server";

export const uuidPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export function lastClosedDay(now = Date.now()) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo" }).format(now - 86400000);
}

// Both readers currently operate on a closed day at UTC−3.
export function matchesBusinessDay(day: string, zone: string) {
  if (!zone || !/^20\d{2}-\d{2}-\d{2}$/.test(day) || day > lastClosedDay()) return false;
  try {
    const f = new Intl.DateTimeFormat("sv-SE", { timeZone: zone });
    const start = Date.parse(day + "T00:00:00-03:00");
    return (
      f.format(start) === day &&
      f.format(start - 1) !== day &&
      f.format(start + 86399999) === day &&
      f.format(start + 86400000) !== day
    );
  } catch {
    return false;
  }
}

// The active organization is resolved again on every request, including MFA.
// No organization, role or permitted site list is trusted from the client.
export async function salesSetupAccess() {
  const session = await createClient();
  const { data, error } = await session.auth.getClaims();
  const claims = data?.claims;
  if (error || !claims?.sub || claims.is_anonymous === true) return null;
  const userId = String(claims.sub);
  const [settings, org] = await Promise.all([
    session.rpc("get_current_user_auth_settings"),
    getCurrentOrganization(userId),
  ]);
  if (
    settings.error ||
    typeof settings.data?.effective_mfa_required !== "boolean" ||
    (settings.data.effective_mfa_required && claims.aal !== "aal2") ||
    !org ||
    !["owner", "admin"].includes(org.role)
  )
    return null;
  const sites = await session
    .from("sites")
    .select("id,name,timezone")
    .eq("organization_id", org.id)
    .order("name")
    .limit(501);
  if (sites.error || !sites.data || sites.data.length > 500) return null;
  return {
    userId,
    organizationId: org.id,
    sites: sites.data.map((s) => ({
      id: String(s.id),
      name: String(s.name),
      timezone: String(s.timezone),
    })),
  };
}
