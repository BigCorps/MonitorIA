import { createClient } from "@/src/lib/supabase/server";

export type InstallerAgent = {
  id: string;
  name: string;
  siteName: string;
  siteTimezone: string;
  status: string;
  version: string | null;
  platform: string | null;
  architecture: string | null;
  lastHeartbeatAt: string | null;
  cpuPercent: number | null;
  memoryBytes: number | null;
  diskFreeBytes: number | null;
  queuedEvents: number;
};

export type InstallerPlatform = "windows" | "linux-x64" | "linux-arm64";

export type InstallerDownload = {
  platform: InstallerPlatform;
  label: string;
  available: boolean;
};

export type StoreDistribution = {
  label: string;
  available: boolean;
  url: string | null;
};

export type InstallerWorkspace = {
  agents: InstallerAgent[];
  pairedCameras: number;
  totalCameras: number;
  recommendedVersion: string;
  downloads: InstallerDownload[];
  storeDistribution: StoreDistribution;
  downloadAvailable: boolean;
};

/**
 * Versão oficial atual do Agent.
 *
 * Atualize este único valor quando uma nova versão direta for publicada.
 * Windows 24/7, Linux e o fallback de versão recomendada usam a mesma fonte.
 */
export const CURRENT_AGENT_VERSION = "1.0.6"; // Keep the published fallback until the coordinated release cutover.
export const NEXT_AGENT_VERSION = "1.0.9";
export const ANDROID_CONVENTIONAL_RELEASE_VERSION = "0.3.1";
export const ANDROID_PDV_RELEASE_VERSION = "0.2.22-private";
const DOWNLOADS_ROOT = "https://github.com/BigCorps/MonitorIA-Downloads/releases/download/";
export const V109_INSTALLER_URLS = {
  windows: DOWNLOADS_ROOT + "rc-v109-339046a946a8-windows-247/MonitorIA-Setup.exe",
  "linux-x64": DOWNLOADS_ROOT + "rc-v109-339046a946a8-linux-x64/monitoria-agent-linux-x64-1.0.9.tar.gz",
  "linux-arm64": DOWNLOADS_ROOT + "rc-v109-339046a946a8-linux-arm64/monitoria-agent-linux-arm64-1.0.9.tar.gz",
} as const;
export const V109_ANDROID_URL = DOWNLOADS_ROOT + "rc-v109-339046a946a8-android-conventional/MonitorIA-Android-0.3.1.apk";
export const V109_PDV_URL = DOWNLOADS_ROOT + "rc-v109-339046a946a8-android-pdv/MonitorIA-Android-PDV-0.2.22-private.apk";

/**
 * Downloads diretos usam a URL versionada da release.
 *
 * Não usamos /releases/latest/download aqui porque o nome dos assets é
 * reaproveitado entre versões e isso pode manter um download antigo em cache.
 * A URL versionada é determinística e imutável para cada release.
 */
export const DEFAULT_INSTALLER_URLS: Record<InstallerPlatform, string> = {
  windows:
    `https://github.com/BigCorps/MonitorIA-Downloads/releases/download/agent-v${CURRENT_AGENT_VERSION}/MonitorIA-Setup.exe`,
  "linux-x64":
    `https://github.com/BigCorps/MonitorIA-Downloads/releases/download/agent-v${CURRENT_AGENT_VERSION}/monitoria-agent-linux-x64.tar.gz`,
  "linux-arm64":
    `https://github.com/BigCorps/MonitorIA-Downloads/releases/download/agent-v${CURRENT_AGENT_VERSION}/monitoria-agent-linux-arm64.tar.gz`,
};

export const STORE_INSTALLER_FILENAME = "MonitorIA-Store-Setup.exe";

export function storeInstallerUrlFor(version: string): string {
  const limpa = version.trim().replace(/^v/i, "");

  if (!/^\d+\.\d+\.\d+$/.test(limpa)) {
    throw new Error(
      `Versão inválida para a URL da Microsoft Store: "${version}". ` +
        `Use o formato X.Y.Z, sem "latest" e sem prefixo.`,
    );
  }

  return (
    "https://github.com/BigCorps/MonitorIA/releases/download/" +
    `agent-v${limpa}/${STORE_INSTALLER_FILENAME}`
  );
}

const PLATFORM_LABELS: Record<InstallerPlatform, string> = {
  windows: "Windows 10/11 · 64 bits",
  "linux-x64": "Linux · x86_64",
  "linux-arm64": "Linux · ARM64",
};

const INSTALLER_DOWNLOAD_ENV: Record<InstallerPlatform, string> = {
  windows: "AGENT_WINDOWS_DOWNLOAD_URL",
  "linux-x64": "AGENT_LINUX_X64_DOWNLOAD_URL",
  "linux-arm64": "AGENT_LINUX_ARM64_DOWNLOAD_URL",
};
const INSTALLER_FILENAMES: Record<InstallerPlatform, string> = {
  windows: "MonitorIA-Setup.exe",
  "linux-x64": "monitoria-agent-linux-x64.tar.gz",
  "linux-arm64": "monitoria-agent-linux-arm64.tar.gz",
};
const INSTALLER_PLATFORMS: readonly InstallerPlatform[] = ["windows", "linux-x64", "linux-arm64"];

/**
 * Rollout requires both flags and all three exact GitHub Releases paths to
 * match. The existing production 1.0.4 settings remain valid when this code
 * ships; 1.0.5 is selected only when all settings are promoted together.
 * Fail closed on partial/invalid production configuration.
 */
function publishedInstallerVersion(): "1.0.4" | "1.0.5" | "1.0.6" | "1.0.9" | null {
  const recommended = process.env.AGENT_RECOMMENDED_VERSION?.trim();
  const published = process.env.AGENT_DOWNLOAD_PUBLISHED_VERSION?.trim();
  if (recommended !== published ||
      (published !== "1.0.4" && published !== "1.0.5" && published !== "1.0.6" && published !== "1.0.9")) return null;
  return published;
}

function validatedReleaseUrl(platform: InstallerPlatform, version: "1.0.4" | "1.0.5" | "1.0.6" | "1.0.9"): string | null {
  const raw = process.env[INSTALLER_DOWNLOAD_ENV[platform]]?.trim();
  if (!raw) return null;
  if (version === "1.0.9") return raw === V109_INSTALLER_URLS[platform] ? raw : null;
  try {
    const url = new URL(raw);
    const releaseRepo = version === "1.0.5" || version === "1.0.6" ? "MonitorIA-Downloads" : "MonitorIA";
    const basePath = "/BigCorps/" + releaseRepo + "/releases/download/";
    const pathname = basePath + "agent-v" + version + "/" + INSTALLER_FILENAMES[platform];
    // A correção de CPUs antigas tem release imutável separada, somente Windows 24/7.
    // Linux e Microsoft Store continuam no canal 1.0.6 original.
    const windowsLegacyPath = basePath +
      "agent-v1.0.6-windows-compat1/MonitorIA-Setup.exe";
    const compatibleWindowsRelease = platform === "windows" && version === "1.0.6" &&
      url.pathname === windowsLegacyPath;
    if (url.protocol !== "https:" || url.origin !== "https://github.com" ||
        (url.pathname !== pathname && !compatibleWindowsRelease) ||
        url.username || url.password || url.search || url.hash) return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function installerUrlFor(platform: InstallerPlatform): string {
  const recommended = process.env.AGENT_RECOMMENDED_VERSION?.trim();
  const published = process.env.AGENT_DOWNLOAD_PUBLISHED_VERSION?.trim();
  // Local development only: no release flags configured. Production already
  // has both settings; never fall back to a different version when partial.
  if (!recommended && !published) return DEFAULT_INSTALLER_URLS[platform];
  const version = publishedInstallerVersion();
  if (!version) return "";
  if (INSTALLER_PLATFORMS.some((p) => !validatedReleaseUrl(p, version))) return "";
  return validatedReleaseUrl(platform, version) ?? "";
}

/** Public APK is separately gated; no pilot APK or unsigned draft can be returned. */
export function androidInstallerUrl(): string {
  if (publishedInstallerVersion() !== NEXT_AGENT_VERSION ||
      !installerUrlFor("windows") ||
      process.env.MONITORIA_ANDROID_CONVENTIONAL_ENABLED !== "true" ||
      process.env.NEXT_PUBLIC_MONITORIA_ANDROID_DOWNLOAD_ENABLED !== "true") return "";
  return process.env.AGENT_ANDROID_DOWNLOAD_URL?.trim() === V109_ANDROID_URL ? V109_ANDROID_URL : "";
}

export function recommendedDesktopVersion(): string {
  return publishedInstallerVersion() && installerUrlFor("windows") ? publishedInstallerVersion()! : CURRENT_AGENT_VERSION;
}

export function recommendedVersionForAgent(agent: Pick<InstallerAgent, "version" | "platform">, desktop: string): string | null {
  if (agent.platform !== "android") return desktop;
  if (desktop !== NEXT_AGENT_VERSION) return null;
  if (agent.version?.endsWith("-private")) return process.env.MONITORIA_PDV_V109_PUBLISHED === "true" ? ANDROID_PDV_RELEASE_VERSION : null;
  return androidInstallerUrl() ? ANDROID_CONVENTIONAL_RELEASE_VERSION : null;
}

export function publicStoreUrl() {
  const configured = process.env.MONITORIA_STORE_PUBLIC_URL?.trim();

  if (!configured) return null;

  try {
    const parsed = new URL(configured);

    if (
      parsed.protocol !== "https:" ||
      parsed.hostname.toLowerCase() !== "apps.microsoft.com"
    ) {
      return null;
    }

    return parsed.toString();
  } catch {
    return null;
  }
}

export function isInstallerPlatform(value: string): value is InstallerPlatform {
  return value === "windows" || value === "linux-x64" || value === "linux-arm64";
}

function relationOne<T>(value: T | T[] | null | undefined): T | null {
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}

export async function getInstallerWorkspace(
  organizationId: string,
): Promise<InstallerWorkspace> {
  const supabase = await createClient();

  const [agentResult, cameraResult] = await Promise.all([
    supabase
      .from("agents")
      .select(`
        id,
        name,
        status,
        version,
        platform,
        architecture,
        last_heartbeat_at,
        site:sites(name,timezone)
      `)
      .eq("organization_id", organizationId)
      .order("created_at", { ascending: true }),
    supabase
      .from("cameras")
      .select("id,pairing_status")
      .eq("organization_id", organizationId),
  ]);

  if (agentResult.error) {
    console.error(
      "Falha ao carregar instaladores:",
      agentResult.error.message,
    );
  }

  const agentRows = agentResult.data ?? [];
  const agentIds = agentRows.map((agent: any) => String(agent.id));
  const healthByAgent = new Map<string, any>();

  if (agentIds.length) {
    const { data: healthRows, error } = await supabase
      .from("agent_health")
      .select(
        "agent_id,recorded_at,cpu_percent,memory_bytes,disk_free_bytes,queued_events",
      )
      .eq("organization_id", organizationId)
      .in("agent_id", agentIds)
      .order("recorded_at", { ascending: false })
      .limit(Math.min(1000, Math.max(100, agentIds.length * 25)));

    if (error) {
      console.error("Falha ao carregar saúde do Agent:", error.message);
    }

    for (const health of healthRows ?? []) {
      const agentId = String((health as any).agent_id);
      if (!healthByAgent.has(agentId)) {
        healthByAgent.set(agentId, health);
      }
    }
  }

  const agents: InstallerAgent[] = agentRows.map((agent: any) => {
    const site = relationOne(agent.site);
    const health = healthByAgent.get(String(agent.id));
    return {
      id: String(agent.id),
      name: String(agent.name),
      siteName: String((site as any)?.name ?? "Local"),
      siteTimezone: String(
        (site as any)?.timezone ?? "America/Sao_Paulo",
      ),
      status: String(agent.status),
      version: agent.version ? String(agent.version) : null,
      platform: agent.platform ? String(agent.platform) : null,
      architecture: agent.architecture
        ? String(agent.architecture)
        : null,
      lastHeartbeatAt: agent.last_heartbeat_at
        ? String(agent.last_heartbeat_at)
        : null,
      cpuPercent:
        health?.cpu_percent === null || health?.cpu_percent === undefined
          ? null
          : Number(health.cpu_percent),
      memoryBytes:
        health?.memory_bytes === null ||
        health?.memory_bytes === undefined
          ? null
          : Number(health.memory_bytes),
      diskFreeBytes:
        health?.disk_free_bytes === null || health?.disk_free_bytes === undefined
          ? null
          : Number(health.disk_free_bytes),
      queuedEvents: Number(health?.queued_events ?? 0),
    };
  });

  const cameras = cameraResult.data ?? [];

  const downloads: InstallerDownload[] = (
    ["windows", "linux-x64", "linux-arm64"] as const
  ).map((platform) => ({
    platform,
    label: PLATFORM_LABELS[platform],
    available: Boolean(installerUrlFor(platform)),
  }));

  const storeUrl = publicStoreUrl();

  return {
    agents,
    totalCameras: cameras.length,
    pairedCameras: cameras.filter(
      (camera: any) => camera.pairing_status === "paired",
    ).length,
    recommendedVersion:
      recommendedDesktopVersion(),
    downloads,
    storeDistribution: {
      label: "Microsoft Store",
      available: Boolean(storeUrl),
      url: storeUrl,
    },
    downloadAvailable:
      downloads.some((download) => download.available) || Boolean(storeUrl),
  };
}
