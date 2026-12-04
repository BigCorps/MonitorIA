import { execFile } from "node:child_process";
import path from "node:path";
import { VipMosaicInstallation } from "./installation.js";
import { readVipMosaicLayout, registerVipMosaicLayout } from "./register-layout.js";

const dpapiCommand = (operation: "Protect" | "Unprotect") => Buffer.from(`
  $ErrorActionPreference = 'Stop'
  Add-Type -AssemblyName System.Security
  $inputBytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
  $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
  $entropy = [Text.Encoding]::UTF8.GetBytes('MonitorIA.VIP.Mosaic.Installation.v1')
  try {
    $result = [Security.Cryptography.ProtectedData]::${operation}($inputBytes, $entropy, $scope)
    [Console]::Write([Convert]::ToBase64String($result))
  } finally {
    [Array]::Clear($inputBytes, 0, $inputBytes.Length)
    if ($result) { [Array]::Clear($result, 0, $result.Length) }
  }
`, "utf16le").toString("base64");

export async function openWindowsVipMosaicInstallation(backendOrigin: string) {
  const { SystemRoot, LOCALAPPDATA } = process.env;
  if (process.platform !== "win32" || !SystemRoot || !LOCALAPPDATA ||
      !path.isAbsolute(SystemRoot) || !path.isAbsolute(LOCALAPPDATA)) {
    throw new Error("vip_windows_profile_unavailable");
  }

  function transform(operation: "Protect" | "Unprotect", base64: string) {
    const executable = path.join(SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    return new Promise<string>((resolve, reject) => {
      const child = execFile(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", dpapiCommand(operation)], {
        windowsHide: true, timeout: 10_000, maxBuffer: 16_384, env: { SystemRoot, LOCALAPPDATA },
      }, (error, stdout) => {
        if (error || !/^[A-Za-z0-9+/]+={0,2}$/.test(stdout)) reject(new Error("vip_windows_vault_unavailable"));
        else resolve(stdout);
      });
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(base64);
    });
  }

  const root = path.join(LOCALAPPDATA, "MonitorIA-VIP", "Mosaico");
  const installation = await VipMosaicInstallation.open(root, backendOrigin, {
    protect: (plain) => transform("Protect", Buffer.from(plain, "utf8").toString("base64")),
    reveal: async (sealed) => Buffer.from(await transform("Unprotect", sealed), "base64").toString("utf8"),
  });
  return {
    root, installation,
    pair: (code: string) => installation.pair(code),
    pairingStatus: () => installation.pairingStatus(),
    configuration: () => installation.configuration(),
    readLayout: (groupId: string) => readVipMosaicLayout(root, installation, groupId),
    registerLayout: (draft: unknown) => registerVipMosaicLayout(root, installation, draft),
  };
}

export { startFixedMosaicDesktop, verifyStartReference } from "./desktop-monitor.js";
