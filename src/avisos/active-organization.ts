/** Selection is an input, never authorization: always re-check current RLS membership.
 * Multiple memberships require an explicit selector; the first entry is never authority. */
export function selectAvisoOrganization(memberships: readonly { organization_id: string }[], selected?: string | null) {
  if (selected) {
    if (!/^[0-9a-f-]{36}$/i.test(selected) || !memberships.some(m => m.organization_id === selected)) throw Error("active_organization_invalid");
    return selected;
  }
  if (memberships.length !== 1) throw Error(memberships.length ? "active_organization_required" : "organization_required");
  return memberships[0].organization_id;
}
