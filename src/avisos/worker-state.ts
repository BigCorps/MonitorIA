/** Volume caps from the former pilot must never block a paying customer.
 * Security and credit reservations remain enforced by the database. */
export function avisoPilotRuntimeAuthorized(status: Record<string, unknown> | null): status is Record<string, unknown> {
  return status?.deliveryEnabled === true && typeof status.paidEnabled === "boolean";
}
