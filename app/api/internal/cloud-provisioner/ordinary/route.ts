import { handleOrdinaryReconcile } from "@/src/cloud-assisted/provisioner-server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) { return handleOrdinaryReconcile(request); }
