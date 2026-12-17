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
