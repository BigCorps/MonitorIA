import { requestPdvClientCredentials, readPdvSalesPage, readPdvSaleDetail, type PdvOfficialSaleReference } from "./official-api";
import { createPdvTokenLease, withPdvToken, type PdvTokenLease, type TokenSource } from "./token-lease";
import type { PdvSaleReference } from "./sync-batch";
import { instantFromPdvLocal, pdvProviderLocalDay } from "./provider-time";
import type { SyncWindow } from "./sync-plan";

/** The supplier's date filter is reliable at calendar-day granularity.
 * Use both local dates for a window that crosses midnight. */
export function officialPdvDays(window: SyncWindow, timeZone: string): string[] {
  const first = pdvProviderLocalDay(window.from, timeZone);
  const last = pdvProviderLocalDay(window.to, timeZone);
  if (Date.parse(window.to) <= Date.parse(window.from) || Date.parse(last) - Date.parse(first) > 86400_000)
    throw new Error("pdv_window_invalid");
  return first === last ? [last] : [last, first];
}

/** A distinct source per authorized branch. Only filtered, minimized DTOs leave this adapter. */
export function createOfficialPdvSource(input: Readonly<{
  organizationId: string;
  authorizedOrganizationId: string;
  branchId: string;
  terminalIds: readonly string[];
  supplierScopeVerified: boolean;
  verifiedTimeZone: string;
  credentials: Readonly<{ code: string; apiToken: string; clientId: string }>;
  beforeRequest(): Promise<void>;
  reserveRequestSlot(): Promise<void>;
  bindToken?: (grant: TokenSource) => PdvTokenLease;
  request?: typeof fetch;
}>) {
  if (!input.organizationId || input.organizationId !== input.authorizedOrganizationId ||
      !input.supplierScopeVerified || !input.verifiedTimeZone || input.credentials.code !== input.branchId ||
      input.credentials.clientId !== input.branchId || !/^[1-9]\d{0,9}$/.test(input.branchId) ||
      !input.terminalIds.length || input.terminalIds.some(id => !/^[a-zA-Z0-9:_-]{1,60}$/.test(id)))
    throw new Error("pdv_source_scope_invalid");
  const branchId = input.branchId, terminals = new Set(input.terminalIds.map(id => id.toUpperCase()));
  const credentials = { ...input.credentials };
  const localDate = (value: string | null) => instantFromPdvLocal(value, input.verifiedTimeZone);
  const request: typeof fetch = async (url, init) => {
    await input.beforeRequest();
    await input.reserveRequestSlot();
    return (input.request ?? fetch)(url, init);
  };
  const grant = () => requestPdvClientCredentials(credentials, request);
  const lease = input.bindToken ? input.bindToken(grant) : createPdvTokenLease(grant);
  const auth = (accessToken: string) => ({ accessToken, clientId: credentials.clientId });
  return {
    async listDay(day: string, pageNumber: number) {
      const page = await withPdvToken(lease, token => readPdvSalesPage(auth(token), day, branchId, pageNumber, request));
      const references: PdvOfficialSaleReference[] = [];
      let invalidTimes = 0;
      for (const ref of page.references) {
        if (!terminals.has(ref.terminalId)) continue;
        try {
          references.push({ ...ref, openedAt: localDate(ref.openedAt), receivedAt: localDate(ref.receivedAt),
            reversedAt: localDate(ref.reversedAt) });
        } catch { invalidTimes++; }
      }
      return { ...page, returned: page.references.length, references, invalidTimes };
    },
    async details(ref: PdvSaleReference & { providerTerminalId?: string }) {
      if (ref.branchId !== branchId || !terminals.has(ref.terminalId.toUpperCase()))
        throw new Error("pdv_batch_branch_or_key_invalid");
      const sale = await withPdvToken(lease, token => readPdvSaleDetail(auth(token), ref, branchId, request));
      return { ...sale, providerOpenedAt: sale.openedAt, providerReceivedAt: sale.receivedAt, openedAt: localDate(sale.openedAt), receivedAt: localDate(sale.receivedAt),
        reversedAt: localDate(sale.reversedAt),
        items: sale.items.map(item => ({ ...item, movedAt: localDate(item.movedAt), cancelledAt: localDate(item.cancelledAt) })) };
    },
  };
}

export type OfficialPdvSource = ReturnType<typeof createOfficialPdvSource>;
