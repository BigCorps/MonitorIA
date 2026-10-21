import { redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { StorageLoading } from "./storage-loading";
import { StorageShell } from "./storage-shell";

export default async function Loading() {
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);
  if (!organization) redirect("/onboarding");
  return <StorageShell organizationName={organization.name} userEmail={user.email}>
    <StorageLoading />
  </StorageShell>;
}
