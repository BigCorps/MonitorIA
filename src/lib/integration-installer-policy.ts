import { recommendedDesktopVersion, V109_INSTALLER_URLS, V109_PDV_URL } from "./installer-data";

/** Separate pilot download; never replaces the ordinary Windows installer. */
export const INTEGRATION_WINDOWS_INSTALLER_URL =
  "https://github.com/BigCorps/MonitorIA-Downloads/releases/download/pdv-pilot-b0136683ea9b-40868863727/MonitorIA-PDV-Pilot-1.0.6-b0136683ea9b.exe";

/** Signed Android 13+ preview; pairing and PDV activation remain separately gated. */
export const INTEGRATION_ANDROID_APK_URL =
  "https://github.com/BigCorps/MonitorIA-Downloads/releases/download/android-preview-c37ddd359b60-44767619565/MonitorIA-Android-Preview-0.2.11-private-c37ddd359b60.apk";

export function integrationAndroidInstallerUrl(): string {
  return recommendedDesktopVersion() === "1.0.9" && process.env.MONITORIA_PDV_V109_PUBLISHED === "true"
    ? V109_PDV_URL : INTEGRATION_ANDROID_APK_URL;
}

export type IntegrationInstallerDependencies = {
  getUser(): Promise<{ id: string } | null>;
  getOrganization(userId: string): Promise<{ id: string } | null>;
  hasMembership(userId: string, organizationId: string): Promise<boolean>;
  getConnection(organizationId: string): Promise<{ id: string; status: string } | null>;
};

export type IntegrationInstallerResult =
  | { status: "available"; url: string }
  | { status: "authentication_required" | "integration_required" | "unavailable" };

export async function resolveIntegrationWindowsInstaller(
  deps: IntegrationInstallerDependencies,
): Promise<IntegrationInstallerResult> {
  try {
    const user = await deps.getUser();
    if (!user) return { status: "authentication_required" };
    const organization = await deps.getOrganization(user.id);
    if (!organization || !await deps.hasMembership(user.id, organization.id)) {
      return { status: "integration_required" };
    }
    const connection = await deps.getConnection(organization.id);
    // Paused is a configured connection awaiting activation, not a missing one.
    if (!connection?.id || !["paused", "active"].includes(connection.status)) {
      return { status: "integration_required" };
    }
    return { status: "available", url: recommendedDesktopVersion() === "1.0.9" && process.env.MONITORIA_PDV_V109_PUBLISHED === "true" ? V109_INSTALLER_URLS.windows : INTEGRATION_WINDOWS_INSTALLER_URL };
  } catch {
    // Missing schema, credentials or query failures must not expose the offer.
    return { status: "unavailable" };
  }
}
