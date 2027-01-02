/** Provider selection for a server-owned reservation. Never pass client JSON.
 * The caller checks authorization and validates ownership, time, size, type and
 * scope before signing. This module cannot grant access or delete an object. */
import type { ExpectedEvidence, Scope } from "./r2-evidence";

type Provider = "supabase" | "r2";
type Capability = "signed-supabase" | "binary-v1" | "both";
type Rollout =
  | { mode:"off" }
  | { mode:"pilot"; scopes: readonly Scope[] }
  | { mode:"all" };

export type EvidenceReservation =
  | {state:"new"; rollout:Rollout; capability:Capability; expected:ExpectedEvidence}
  | {state:"reserved"; provider:Provider; capability:Capability}
  | {state:"verified"; provider:Provider}
  | {state:"missing"|"deleted"|"invalid"|"blocked"};

type Route = "unavailable" | Provider;

const same = (a:Scope,b:Scope) => a.organizationId===b.organizationId &&
  a.siteId===b.siteId && a.cameraId===b.cameraId;

/** Existing reservations remain bound to a single destination, even during a
 * rollback. Missing records must not be inferred from a path or camera name. */
export function evidenceDestination(
  row: EvidenceReservation,
  availability: {supabase:boolean; r2:boolean},
): Route {
  if (row.state === "verified" || row.state === "reserved") {
    if (row.provider!=="r2" && row.provider!=="supabase") return "unavailable";
    if (row.state==="reserved" && row.capability!=="both" &&
        row.capability!==(row.provider==="r2" ? "binary-v1" : "signed-supabase"))
      return "unavailable";
    return availability[row.provider]===true ? row.provider : "unavailable";
  }
  if (row.state !== "new") return "unavailable";
  const {rollout, capability, expected} = row;
  const enabled = rollout.mode==="all" ||
    (rollout.mode==="pilot" && rollout.scopes.some(scope => same(scope, expected)));
  if (enabled && availability.r2===true && (capability==="binary-v1" || capability==="both"))
    return "r2";
  return availability.supabase===true && (capability==="both" || capability==="signed-supabase")
    ? "supabase" : "unavailable";
}
