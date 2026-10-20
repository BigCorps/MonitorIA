import type { NextRequest } from "next/server";
import { GET as sharedConfig } from "../../config/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Shared config calls authenticateAgent and skips discovery for server-bound Android identities.
export async function GET(request: NextRequest) { return sharedConfig(request); }
