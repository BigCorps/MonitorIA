import { protectCommercialEnabled } from "./release";

type EntryClient = {
  rpc(name: "protect_entry_context"): PromiseLike<{ data: unknown; error: unknown }>;
};

export function isProtectEntryPath(path: string) {
  const pathname = path.split(/[?#]/, 1)[0];
  return ["/", "/dashboard", "/onboarding", "/onboarding/complete"].includes(pathname);
}

export async function protectEntryDestination(client: EntryClient, next: string) {
  if (!protectCommercialEnabled() || !isProtectEntryPath(next)) return null;
  const { data, error } = await client.rpc("protect_entry_context");
  if (error) return null;
  if (data === "setup") return "/protect/start";
  return data === "central" ? "/protect/central" : null;
}
