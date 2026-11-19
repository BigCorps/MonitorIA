import type { PdvLegalSale } from "./contract";

/** Shape explícito do storage: não transportar jamais DTO bruto do PDV Legal. */
export type PdvAuditStorageRows = Readonly<{
  sale: Readonly<{
    organization_id: string;
    branch_code: string;
    terminal_id: string;
    sale_id: string;
    opened_at: string | null;
    received_at: string | null;
    reversed_at: string | null;
    has_item_cancellation: boolean;
    is_reversed: boolean;
    has_payment_record: boolean;
    total_amount: number | null;
    cancelled_amount: number | null;
    registered_units: number;
    cancelled_units: number;
  }>;
  items: readonly Readonly<{
    organization_id: string;
    branch_code: string;
    terminal_id: string;
    sale_id: string;
    line_position: number;
    product_code: string | null;
    sale_reference: string | null;
    product_name: string | null;
    quantity: number;
    is_cancelled: boolean;
    moved_at: string | null;
    cancelled_at: string | null;
  }>[];
}>;

function requireKey(value: string, name: string, maxLength: number) {
  if (!value || value.length > maxLength || /[\r\n]/.test(value))
    throw new Error("pdv_storage_key_invalid_" + name);
  return value;
}
function requireAmount(value: number | null, name: string): number | null {
  if (value === null) return null;
  if (!Number.isFinite(value) || value < 0 || value > 1e12)
    throw new Error("pdv_storage_amount_invalid_" + name);
  return value;
}
function safeDate(value: string | null): string | null {
  if (value === null) return null;
  // A API pode trazer horário local sem offset: não assumir UTC.
  if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(value))
    throw new Error("pdv_storage_timezone_required");
  const millis = Date.parse(value);
  if (!Number.isFinite(millis)) throw new Error("pdv_storage_date_invalid");
  return new Date(millis).toISOString();
}

/**
 * Única transformação autorizada antes de persistir registros.
 * Não dá acesso ao Supabase, não grava dados nem move checkpoint.
 */
export function preparePdvAuditStorageRows(
  organizationId: string,
  normalized: PdvLegalSale,
): PdvAuditStorageRows {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(organizationId))
    throw new Error("pdv_storage_organization_invalid");
  const branch_code = requireKey(normalized.branchId, "branch", 30);
  const terminal_id = requireKey(normalized.terminalId, "terminal", 60);
  const sale_id = requireKey(normalized.saleId, "sale", 120);
  const registered_units = requireAmount(normalized.registeredUnits, "registered_units");
  const cancelled_units = requireAmount(normalized.cancelledUnits, "cancelled_units");
  if (registered_units === null || cancelled_units === null)
    throw new Error("pdv_storage_quantity_missing");
  if (normalized.items.length > 2500) throw new Error("pdv_storage_too_many_items");
  const common = { organization_id: organizationId, branch_code, terminal_id, sale_id };
  return {
    sale: {
      ...common,
      opened_at: safeDate(normalized.openedAt),
      received_at: safeDate(normalized.receivedAt),
      reversed_at: safeDate(normalized.reversedAt),
      has_item_cancellation: normalized.hasCancellation,
      is_reversed: normalized.reversed,
      has_payment_record: normalized.paymentRecorded,
      total_amount: requireAmount(normalized.totalAmount, "total"),
      cancelled_amount: requireAmount(normalized.cancelledAmount, "cancelled"),
      registered_units,
      cancelled_units,
    },
    items: normalized.items.map((item, line_position) => ({
      ...common,
      line_position,
      product_code: item.productCode,
      sale_reference: item.reference,
      product_name: item.productName??null,
      quantity: requireAmount(item.quantity, "quantity")!,
      is_cancelled: item.cancelled,
      moved_at: safeDate(item.movedAt),
      cancelled_at: safeDate(item.cancelledAt),
    })),
  };
}
