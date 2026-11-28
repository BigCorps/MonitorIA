// @ts-ignore Deno requires the extension; Next typechecks this helper through its Node test.
import { confirmProtectPix, protectBankTxid } from "./confirmation.ts";

export type ChargeClaim = {
  order_id: string;
  txid: string;
  amount_cents: number;
  check_token: string;
};
type State = "paid" | "pending" | "review" | "unavailable" | "checking" | "closed_unpaid";
type Result = { data: unknown; error: { code?: string; message?: string } | null };
type Ports = {
  readBank: (txid: string) => Promise<unknown>;
  rpc: (name: string, args: Record<string, unknown>) => Promise<Result>;
};

const reviewCodes = new Set([
  "protect_site_no_longer_available", "protect_payment_mismatch", "protect_invalid_payment",
  "protect_payment_predates_order", "protect_order_lines_mismatch", "protect_order_already_paid",
]);

export async function reconcileProtectCharge(claim: ChargeClaim, organization: string, ports: Ports): Promise<State> {
  const identity = { p_org: organization, p_order: claim.order_id, p_token: claim.check_token };
  const finish = async (
    result: "pending" | "bank_unavailable" | "bank_mismatch" | "settlement_conflict" | "closed_unpaid",
    resultState: State,
  ): Promise<State> => {
    const { data, error } = await ports.rpc("protect_finish_pix_check", { ...identity, p_result: result });
    if (error) return "unavailable";
    return data === true ? resultState : "checking";
  };
  if (!protectBankTxid.test(claim.txid)) return finish("bank_mismatch", "review");
  const response = await ports.readBank(claim.txid).catch(() => null);
  if (!response) return finish("bank_unavailable", "unavailable");
  const confirmation = confirmProtectPix(response, claim.txid, claim.amount_cents);
  if (confirmation.status === "unavailable") return finish("bank_unavailable", "unavailable");
  if (confirmation.status === "pending") return finish("pending", "pending");
  if (confirmation.status === "closed_unpaid") return finish("closed_unpaid", "closed_unpaid");
  if (confirmation.status === "review") return finish("bank_mismatch", "review");
  const { data, error } = await ports.rpc("protect_settle_verified_pix", {
    ...identity,
    p_txid: claim.txid,
    p_amount_cents: claim.amount_cents,
    p_payment_id: confirmation.paymentId,
    p_paid_at: confirmation.paidAt,
  });
  if (!error) return data === true ? "paid" : "checking";
  if (error.code === "23505" || (error.code === "P0001" && reviewCodes.has(error.message ?? ""))) {
    return finish("settlement_conflict", "review");
  }
  return finish("bank_unavailable", "unavailable");
}
