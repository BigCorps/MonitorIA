import { z } from "zod";
/** Declarative preparation only. No shell execution, remote VM access or secret material. */
export function provisioningPlan(installationId: string) {
  const id = z.string().uuid().parse(installationId);
  return {
    version: 1,
    status: "manual_provisioning_required",
    installationId: id,
    linuxUser: `mc${BigInt(`0x${id.replaceAll("-", "")}`)
      .toString(36)
      .padStart(25, "0")}`,
    stateDirectory: `/var/lib/monitoria-cloud/${id}`,
    isolation: {
      dedicatedUser: true,
      dedicatedHome: true,
      dedicatedNetworkNamespace: true,
      sharedHostNetwork: false,
      sharedVolumes: false,
      rootless: true,
      readOnlyRootFilesystem: true,
      noNewPrivileges: true,
      dropAllCapabilities: true,
      memoryMaxMiB: 1024,
      tasksMax: 128,
      cpuQuotaPercent: 100,
      defaultDenyEgress: true,
      denyCloudMetadata: true,
      denyOtherInstallations: true,
    },
    secrets: {
      location: "vm_local_only",
      directoryMode: "0700",
      fileMode: "0600",
      acceptViaWebApi: false,
    },
    networkGate:
      "pin_public_addresses_and_port_before_each_connection_no_redirects",
    reconnectGate: "revalidate_and_repin_before_reconnect",
  } as const;
}
