import { requestTabletCloudToken, readTabletCloudBranches, readTabletCloudSalesPage, type TabletCloudCredentials } from "./tabletcloud-api";
import { createPdvTokenLease, withPdvToken } from "./token-lease";
import type { PdvAuthorizedBranch } from "./authorized-terminals";
import type { SyncWindow } from "./sync-plan";

/** One-shot, user-initiated discovery. No scheduler, DB access or token serialization. */
export async function discoverTabletCloudConnection(input: Readonly<{
  credentials: TabletCloudCredentials; allowedBranches: readonly PdvAuthorizedBranch[];
  window: SyncWindow; verifiedTimeZone: string;
  reserveRequestSlot(): Promise<void>; request?: typeof fetch;
}>): Promise<PdvAuthorizedBranch[]> {
  if (!input.allowedBranches.length || input.allowedBranches.length > 5 || !input.verifiedTimeZone)
    throw new Error("pdv_source_scope_invalid");
  const request: typeof fetch = async (url, init) => {
    await input.reserveRequestSlot();
    return (input.request ?? fetch)(url, init);
  };
  const lease = createPdvTokenLease(() => requestTabletCloudToken(input.credentials, request));
  const branches = await withPdvToken(lease, token => readTabletCloudBranches(token, input.allowedBranches.map(b => b.code), request));
  const result: PdvAuthorizedBranch[] = [];
  for (const branch of branches) {
    const allowed = input.allowedBranches.find(b => b.code === branch.code)!;
    const page = await withPdvToken(lease, token => readTabletCloudSalesPage(token, input.window, branch.code, null, input.verifiedTimeZone, request));
    const observed = new Set(page.references.map(ref => ref.terminalId));
    result.push({ ...branch, terminalIds: allowed.terminalIds.filter(mac => observed.has(mac)) });
  }
  // Only terminals actually observed on the sampled page, not a claim of complete inventory.
  return result;
}
