import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_INSTALLER_URLS, installerUrlFor } from "../src/lib/installer-data";

const keys = [
  "AGENT_RECOMMENDED_VERSION", "AGENT_DOWNLOAD_PUBLISHED_VERSION",
  "AGENT_WINDOWS_DOWNLOAD_URL", "AGENT_LINUX_X64_DOWNLOAD_URL",
  "AGENT_LINUX_ARM64_DOWNLOAD_URL",
] as const;

test("v104 download gate needs explicit version and every exact versioned GitHub asset URL", () => {
  const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    for (const key of keys) delete process.env[key];
    assert.equal(installerUrlFor("windows"), DEFAULT_INSTALLER_URLS.windows);
    process.env.AGENT_RECOMMENDED_VERSION = "1.0.4";
    assert.equal(installerUrlFor("linux-x64"), "", "partial production configuration must fail closed");

    process.env.AGENT_DOWNLOAD_PUBLISHED_VERSION = "1.0.4";
    assert.equal(installerUrlFor("windows"), "", "never serve 1.0.3 under v104 gate");

    process.env.AGENT_WINDOWS_DOWNLOAD_URL =
      "https://github.com/BigCorps/MonitorIA/releases/download/agent-v1.0.4/MonitorIA-Setup.exe";
    process.env.AGENT_LINUX_X64_DOWNLOAD_URL =
      "https://github.com/BigCorps/MonitorIA/releases/download/agent-v1.0.4/monitoria-agent-linux-x64.tar.gz";
    process.env.AGENT_LINUX_ARM64_DOWNLOAD_URL =
      "https://github.com/BigCorps/MonitorIA/releases/download/agent-v1.0.4/monitoria-agent-linux-arm64.tar.gz";
    assert.ok(installerUrlFor("windows").endsWith(".exe"));
    assert.ok(installerUrlFor("linux-arm64").endsWith(".tar.gz"));

    process.env.AGENT_LINUX_ARM64_DOWNLOAD_URL =
      "https://files.public.blob.vercel-storage.com.evil.com/monitoria-1.0.4-linux-arm64.tar.gz";
    assert.equal(installerUrlFor("windows"), "", "partial/bogus release is blocked");
    for (const bad of [
      "https://github.com/BigCorps/MonitorIA/releases/latest/download/monitoria-agent-linux-arm64.tar.gz",
      "https://github.com/BigCorps/MonitorIA/releases/download/agent-v1.0.3/monitoria-agent-linux-arm64.tar.gz",
      "https://github.com/Other/MonitorIA/releases/download/agent-v1.0.4/monitoria-agent-linux-arm64.tar.gz",
      "https://github.com/BigCorps/MonitorIA/releases/download/agent-v1.0.4/MonitorIA-Setup.exe",
      "https://github.com/BigCorps/MonitorIA/releases/download/agent-v1.0.4/monitoria-agent-linux-arm64.tar.gz?x=1",
    ]) {
      process.env.AGENT_LINUX_ARM64_DOWNLOAD_URL = bad;
      assert.equal(installerUrlFor("windows"), "", bad);
    }
    process.env.AGENT_LINUX_ARM64_DOWNLOAD_URL = "";
    assert.equal(installerUrlFor("linux-x64"), "", "missing platform blocks entire release");
  } finally {
    for (const key of keys) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  }
});
