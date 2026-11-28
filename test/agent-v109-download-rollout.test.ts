import assert from "node:assert/strict";
import test from "node:test";
import { installerUrlFor, androidInstallerUrl, V109_INSTALLER_URLS, V109_ANDROID_URL, recommendedDesktopVersion, recommendedVersionForAgent } from "../src/lib/installer-data";

test("v109 requires every exact release URL and a separately enabled conventional APK", () => {
 const saved = {...process.env};
 try {
  Object.assign(process.env, {
   AGENT_RECOMMENDED_VERSION:"1.0.9", AGENT_DOWNLOAD_PUBLISHED_VERSION:"1.0.9",
   AGENT_WINDOWS_DOWNLOAD_URL:V109_INSTALLER_URLS.windows,
   AGENT_LINUX_X64_DOWNLOAD_URL:V109_INSTALLER_URLS["linux-x64"],
   AGENT_LINUX_ARM64_DOWNLOAD_URL:V109_INSTALLER_URLS["linux-arm64"],
   AGENT_ANDROID_DOWNLOAD_URL:V109_ANDROID_URL,
   MONITORIA_ANDROID_CONVENTIONAL_ENABLED:"true",
   NEXT_PUBLIC_MONITORIA_ANDROID_DOWNLOAD_ENABLED:"true",
   MONITORIA_PDV_V109_PUBLISHED:"true",
  });
  assert.equal(recommendedDesktopVersion(),"1.0.9");
  assert.equal(installerUrlFor("windows"),V109_INSTALLER_URLS.windows);
  assert.equal(androidInstallerUrl(),V109_ANDROID_URL);
  assert.equal(recommendedVersionForAgent({platform:"android",version:"0.3.0"},"1.0.9"),"0.3.1");
  assert.equal(recommendedVersionForAgent({platform:"android",version:"0.2.20-private"},"1.0.9"),"0.2.22-private");
  process.env.AGENT_ANDROID_DOWNLOAD_URL=V109_ANDROID_URL.replace(".apk","-UNSIGNED.apk");
  assert.equal(androidInstallerUrl(),"");
  process.env.AGENT_LINUX_ARM64_DOWNLOAD_URL="https://github.com/BigCorps/MonitorIA-Downloads/releases/latest/download/monitoria-agent-linux-arm64.tar.gz";
  assert.equal(installerUrlFor("windows"),"");
  assert.equal(recommendedDesktopVersion(),"1.0.6");
 } finally {
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env,saved);
 }
});
