export type LocalCheckoutScope=Readonly<{branchId:string;terminalId:string;zoneIds:readonly string[]}>;
type OfficialBranch=Readonly<{branch_code:string;site_id:string;terminal_ids:string[];status:string;capture_enabled:boolean}>;

/** A configured official branch must remain enabled. The existing legacy
 * allowlist is only usable when no official branch row exists. Both paths
 * require the already validated camera/terminal assignment. */
export function checkoutGrantAllowed(g:{branchId:string;terminalId:string},siteId:string,rows:readonly OfficialBranch[],legacy:boolean){
 const matching=rows.filter(b=>b.branch_code===g.branchId);
 if(matching.length===0)return legacy;
 return matching.length===1&&matching[0]!.site_id===siteId&&matching[0]!.status==="enabled"&&matching[0]!.capture_enabled===true&&matching[0]!.terminal_ids?.includes(g.terminalId)===true;
}
export function clipMatchesLocalCheckout(scopes:readonly LocalCheckoutScope[],c:{branch_code:string;terminal_id:string;zone_id:string}){
 return scopes.some(s=>s.branchId===c.branch_code&&s.terminalId===c.terminal_id&&s.zoneIds.includes(c.zone_id));
}
