import { handleComplete } from "@/src/cloud-assisted/provisioner-server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Somente a VM provisionadora, autenticada por HMAC. Sem cookies, sem shell. */
export function POST(request: Request) {
  return handleComplete(request);
}
