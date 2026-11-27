import assert from "node:assert/strict";
import test from "node:test";
import { CURRENT_AGENT_VERSION, DEFAULT_INSTALLER_URLS, installerUrlFor, storeInstallerUrlFor } from "../src/lib/installer-data";

const keys = [
  "AGENT_RECOMMENDED_VERSION", "AGENT_DOWNLOAD_PUBLISHED_VERSION",
  "AGENT_WINDOWS_DOWNLOAD_URL", "AGENT_LINUX_X64_DOWNLOAD_URL",
  "AGENT_LINUX_ARM64_DOWNLOAD_URL",
] as const;
type Version = "1.0.4" | "1.0.5" | "1.0.6";
function urls(version: Version) {
  const repo = version === "1.0.5" || version === "1.0.6" ? "MonitorIA-Downloads" : "MonitorIA";
  const base = "https://github.com/BigCorps/" + repo + "/releases/download/agent-v" + version + "/";
  return { windows: base + "MonitorIA-Setup.exe",
    "linux-x64": base + "monitoria-agent-linux-x64.tar.gz",
    "linux-arm64": base + "monitoria-agent-linux-arm64.tar.gz" };
}
function apply(version: Version) {
  process.env.AGENT_RECOMMENDED_VERSION = version;
  process.env.AGENT_DOWNLOAD_PUBLISHED_VERSION = version;
  process.env.AGENT_WINDOWS_DOWNLOAD_URL = urls(version).windows;
  process.env.AGENT_LINUX_X64_DOWNLOAD_URL = urls(version)["linux-x64"];
  process.env.AGENT_LINUX_ARM64_DOWNLOAD_URL = urls(version)["linux-arm64"];
}
test("rollout supports 1.0.4 and promotes exactly 1.0.5 when all five settings match", () => {
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    assert.equal(CURRENT_AGENT_VERSION, "1.0.9");
    for (const key of keys) delete process.env[key];
    assert.equal(installerUrlFor("windows"), DEFAULT_INSTALLER_URLS.windows);
    assert.equal(installerUrlFor("linux-x64"), DEFAULT_INSTALLER_URLS["linux-x64"]);
    apply("1.0.4");
    assert.equal(installerUrlFor("windows"), urls("1.0.4").windows);
    assert.equal(installerUrlFor("linux-arm64"), urls("1.0.4")["linux-arm64"]);
    apply("1.0.6");
    assert.equal(installerUrlFor("windows"), urls("1.0.6").windows);
    const windowsLegacyUrl =
      "https://github.com/BigCorps/MonitorIA-Downloads/releases/download/agent-v1.0.6-windows-compat1/MonitorIA-Setup.exe";
    process.env.AGENT_WINDOWS_DOWNLOAD_URL = windowsLegacyUrl;
    assert.equal(installerUrlFor("windows"), windowsLegacyUrl, "signed legacy installer may be promoted independently");
    assert.equal(installerUrlFor("linux-x64"), urls("1.0.6")["linux-x64"], "Linux x64 remains unchanged");
    assert.equal(installerUrlFor("linux-arm64"), urls("1.0.6")["linux-arm64"], "Linux ARM64 remains unchanged");
    assert.equal(storeInstallerUrlFor("1.0.6"),
      "https://github.com/BigCorps/MonitorIA/releases/download/agent-v1.0.6/MonitorIA-Store-Setup.exe",
      "Microsoft Store installer is not changed");
    process.env.AGENT_LINUX_X64_DOWNLOAD_URL =
      "https://github.com/BigCorps/MonitorIA-Downloads/releases/download/agent-v1.0.6-windows-compat1/monitoria-agent-linux-x64.tar.gz";
    assert.equal(installerUrlFor("windows"), "", "Linux must not accept Windows-only compatibility tag");
    apply("1.0.6");
    process.env.AGENT_WINDOWS_DOWNLOAD_URL = windowsLegacyUrl + "?download=1";
    assert.equal(installerUrlFor("windows"), "", "URL parameters forbidden even for compatible tag");
    apply("1.0.6");
    process.env.AGENT_WINDOWS_DOWNLOAD_URL = windowsLegacyUrl.replace("windows-compat1", "windows-compat2");
    assert.equal(installerUrlFor("windows"), "", "other or future tags are not silently accepted");
    apply("1.0.5");
    assert.equal(installerUrlFor("windows"), urls("1.0.5").windows);
    assert.equal(installerUrlFor("linux-x64"), urls("1.0.5")["linux-x64"]);
    process.env.AGENT_DOWNLOAD_PUBLISHED_VERSION = "1.0.4";
    assert.equal(installerUrlFor("windows"), "");
    apply("1.0.5");
    process.env.AGENT_LINUX_ARM64_DOWNLOAD_URL = urls("1.0.4")["linux-arm64"];
    assert.equal(installerUrlFor("windows"), "", "one stale platform blocks all three");
    apply("1.0.5");
    process.env.AGENT_LINUX_ARM64_DOWNLOAD_URL += "?download=1";
    assert.equal(installerUrlFor("linux-x64"), "", "query parameters forbidden");
    apply("1.0.5");
    process.env.AGENT_WINDOWS_DOWNLOAD_URL = "https://downloads.github.com/BigCorps/MonitorIA/releases/download/agent-v1.0.5/MonitorIA-Setup.exe";
    assert.equal(installerUrlFor("windows"), "", "exact host required");
    apply("1.0.5");
    process.env.AGENT_WINDOWS_DOWNLOAD_URL = "https://github.com/BigCorps/MonitorIA/releases/download/agent-v1.0.5/MonitorIA-Setup.exe";
    assert.equal(installerUrlFor("windows"), "", "private v105 release must never be served publicly");
    apply("1.0.5");
    process.env.AGENT_WINDOWS_DOWNLOAD_URL = "";
    assert.equal(installerUrlFor("linux-arm64"), "");
    assert.equal(storeInstallerUrlFor("1.0.5"), "https://github.com/BigCorps/MonitorIA/releases/download/agent-v1.0.5/MonitorIA-Store-Setup.exe", "Microsoft Store stays on the private-source distribution channel");
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key]!;
    }
  }
});
