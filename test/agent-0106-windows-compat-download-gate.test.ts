import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_INSTALLER_URLS,
  installerUrlFor,
  storeInstallerUrlFor,
} from "../src/lib/installer-data";

const keys = [
  "AGENT_RECOMMENDED_VERSION", "AGENT_DOWNLOAD_PUBLISHED_VERSION",
  "AGENT_WINDOWS_DOWNLOAD_URL", "AGENT_LINUX_X64_DOWNLOAD_URL",
  "AGENT_LINUX_ARM64_DOWNLOAD_URL",
] as const;

const compatWindows =
  "https://github.com/BigCorps/MonitorIA-Downloads/releases/download/agent-v1.0.6-windows-compat1/MonitorIA-Setup.exe";

function setVersion106() {
  process.env.AGENT_RECOMMENDED_VERSION = "1.0.6";
  process.env.AGENT_DOWNLOAD_PUBLISHED_VERSION = "1.0.6";
  process.env.AGENT_WINDOWS_DOWNLOAD_URL = DEFAULT_INSTALLER_URLS.windows;
  process.env.AGENT_LINUX_X64_DOWNLOAD_URL = DEFAULT_INSTALLER_URLS["linux-x64"];
  process.env.AGENT_LINUX_ARM64_DOWNLOAD_URL = DEFAULT_INSTALLER_URLS["linux-arm64"];
}

test("o rollout 1.0.6 muda somente o Windows 24/7 para o asset legado imutável", () => {
  const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    for (const key of keys) delete process.env[key];
    assert.equal(installerUrlFor("windows"), DEFAULT_INSTALLER_URLS.windows);
    setVersion106();
    assert.equal(installerUrlFor("windows"), DEFAULT_INSTALLER_URLS.windows);

    process.env.AGENT_WINDOWS_DOWNLOAD_URL = compatWindows;
    assert.equal(installerUrlFor("windows"), compatWindows);
    assert.equal(installerUrlFor("linux-x64"), DEFAULT_INSTALLER_URLS["linux-x64"]);
    assert.equal(installerUrlFor("linux-arm64"), DEFAULT_INSTALLER_URLS["linux-arm64"]);
    assert.equal(
      storeInstallerUrlFor("1.0.6"),
      "https://github.com/BigCorps/MonitorIA/releases/download/agent-v1.0.6/MonitorIA-Store-Setup.exe",
    );

    // Nunca apontar Linux ou versões antigas para o pacote Windows.
    process.env.AGENT_LINUX_X64_DOWNLOAD_URL = compatWindows;
    assert.equal(installerUrlFor("windows"), "");
    setVersion106();
    process.env.AGENT_WINDOWS_DOWNLOAD_URL = compatWindows;
    process.env.AGENT_RECOMMENDED_VERSION = "1.0.5";
    process.env.AGENT_DOWNLOAD_PUBLISHED_VERSION = "1.0.5";
    assert.equal(installerUrlFor("windows"), "");
    for (const bad of [
      compatWindows + "?download=1",
      compatWindows.replace("github.com", "evil.example"),
      compatWindows.replace("MonitorIA-Downloads", "MonitorIA"),
      compatWindows.replace("agent-v1.0.6-windows-compat1", "agent-v1.0.6-windows-compat2"),
    ]) {
      setVersion106();
      process.env.AGENT_WINDOWS_DOWNLOAD_URL = bad;
      assert.equal(installerUrlFor("windows"), "", "URL não permitida: " + bad);
    }
  } finally {
    for (const key of keys) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key]!;
    }
  }
});
