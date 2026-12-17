import { firstOnboardingWorkspaceId } from "./first-onboarding-workspace";

type Invite = {status:string;usable:boolean;redeemedBy:string|null;redeemedOrganizationId:string|null};
type Organization = {id:string;role:string};

/** Shared by the lead page and both server actions. Treat a failed sites read
 * as an error before calling this helper, never as absence of a first site. */
export function leadWorkspaceStep(
  invite:Invite|null,userId:string|null,organization:Organization|null,hasFirstSite:boolean,
):"unavailable"|"authenticate"|"create_workspace"|"recover_site"|"site_forbidden"|"activate"|"continue" {
  const ownRedemption = Boolean(invite?.status === "redeemed" && userId && organization &&
    invite.redeemedBy === userId && invite.redeemedOrganizationId === organization.id);
  if(!invite?.usable && !ownRedemption) return "unavailable";
  if(!userId) return "authenticate";
  if(!organization) return "create_workspace";
  if(!hasFirstSite) return ["owner","admin"].includes(organization.role) ? "recover_site" : "site_forbidden";
  return ownRedemption ? "continue" : "activate";
}


/** A stale form must never act on a newly selected organization. For a form
 * initially shown without an organization, only the same owner's stable
 * first-workspace ID may be recovered after a concurrent submission. */
export function leadWorkspaceFormMatches(
  form:FormData,userId:string,organization:Organization|null,action:"workspace"|"activate",
):boolean {
  const values=(key:string)=>form.getAll(key);
  const read=(key:string)=>{
    const all=values(key);
    return all.length===1 && typeof all[0]==="string" ? all[0] : null;
  };
  if(read("expected_user_id")!==userId) return false;
  const expected=read("expected_organization_id");
  const mode=read("workspace_form_mode");
  if(!expected) return false;
  if(mode==="existing") return organization!==null && expected===organization.id;
  if(mode!=="create" || action!=="workspace" || expected!==firstOnboardingWorkspaceId(userId)) return false;
  return organization===null || (organization.id===expected && organization.role==="owner");
}
