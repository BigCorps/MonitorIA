import { z } from "zod";

const PdvSale = z.object({
  branchCode: z.string().regex(/^[1-9]\d{0,9}$/),
  terminalId: z.string().regex(/^[A-Fa-f0-9]{12}$/),
  saleId: z.string().min(1).max(120).regex(/^[^\x00-\x1f\x7f]+$/),
  receivedAt: z.string().datetime({ offset: true }),
}).strict();

/**
 * Builds the existing authorized sale-detail URL for a PDV notice receipt.
 * The key format matches loadPdvMonitoringSales; the page itself recomputes
 * the authorized snapshot and returns 404 for anything not visible.
 */
export function pdvSaleReceiptHref(organizationId: string, raw: unknown): string | null {
  if (!z.string().uuid().safeParse(organizationId).success) return null;
  const parsed = PdvSale.safeParse(raw);
  if (!parsed.success) return null;
  const sale = parsed.data;
  const key = [organizationId, sale.branchCode, sale.terminalId, sale.saleId].map(encodeURIComponent).join(":");
  const at = new Date(Date.parse(sale.receivedAt)).toISOString();
  return `/dashboard/events/pdv-sale?key=${encodeURIComponent(key)}&at=${encodeURIComponent(at)}`;
}
