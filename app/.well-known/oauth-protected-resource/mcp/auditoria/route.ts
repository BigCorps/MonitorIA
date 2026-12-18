import { discovery } from "@/src/video-audit/config";
export const dynamic = "force-dynamic";
export function GET(req: Request) {
  return discovery(req, false);
}
