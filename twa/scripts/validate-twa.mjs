#!/usr/bin/env node
/**
 * Preflight guard: evita publicar AAB com host inválido ou sem origens TWA.
 * Rodar ANTES e DEPOIS de bubblewrap build. Somente leitura; não acessa keystore.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const errors = [];
const check = (ok, msg) => { if (!ok) errors.push(msg); };
const raw = read("twa-manifest.json");
const twa = JSON.parse(raw);
const android = read("app/src/main/AndroidManifest.xml");
const gradle = read("app/build.gradle");
const statementXml = read("app/src/main/res/values/strings.xml");
const trustedXml = read("app/src/main/res/values/trusted_origins.xml");
const checksum = read("manifest-checksum.txt").trim();
const currentHash = createHash("sha1").update(raw, "utf8").digest("hex");

check(fs.existsSync(path.join(root, "gradlew")), "Gradle Wrapper gradlew ausente");
check(fs.existsSync(path.join(root, "gradle/wrapper/gradle-wrapper.jar")), "Gradle Wrapper JAR ausente");

check(checksum === currentHash, "Manifest checksum não confere: Bubblewrap pode regenerar e destruir o filtro correto.");
check(twa.packageId === "cam.monitoria.twa", "packageId precisa permanecer cam.monitoria.twa");
check(twa.host === "monitoria.cam", "host principal incorreto");
check(twa.signingKey?.alias === "monitoria", "alias da keystore original incorreto");
check(twa.minSdkVersion === 24, "minSdkVersion inconsistente");
check(twa.appVersionCode === 6 && twa.appVersionName === "1.0.3", "Esperada versão 1.0.3, código 6");
check(/versionCode\s+6\b/.test(gradle) && /versionName\s+"1\.0\.3"/.test(gradle), "Gradle não está na versão 1.0.3 (6)");
check(/minSdkVersion\s+24\b/.test(gradle), "Gradle minSdk precisa ser 24");
check(JSON.stringify(twa.additionalTrustedOrigins) === '["https://vip.monitoria.cam"]', "Origem VIP TWA ausente ou incorreta");
check(android.includes("android.support.customtabs.trusted.ADDITIONAL_TRUSTED_ORIGINS"), "Metadado Android da origem VIP ausente");
check(trustedXml.includes("<item>https://vip.monitoria.cam</item>"), "trusted_origins.xml precisa da URL completa HTTPS");
check(statementXml.includes("https://vip.monitoria.cam") && statementXml.includes("https://monitoria.cam"), "assetStatements sem Standard e VIP");
const filters = Array.from(android.matchAll(/<intent-filter\b[^>]*>([\s\S]*?)<\/intent-filter>/g))
    .map((match) => match[1]).filter((body) => body.includes("android.intent.action.VIEW"));
const hosts = filters.flatMap((body) => Array.from(body.matchAll(/android:host="([^"]+)"/g), (match) => match[1]));
check(hosts.length === 2 && hosts.includes("@string/hostName") && hosts.includes("vip.monitoria.cam"), "Android App Links devem ter exatamente monitoria.cam e vip.monitoria.cam (sem protocolo)");
check(!hosts.some((host) => host.includes("://")), "ERRO: android:host não pode conter https://");
if (errors.length) {
  for (const err of errors) console.error("FALHA:", err);
  process.exit(1);
}
console.log("OK: Android links, origens TWA, keystore alias, versão e checksum consistentes.");
