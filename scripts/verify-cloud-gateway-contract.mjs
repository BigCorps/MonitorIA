import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const ref = "4f25d19201eadc0fd1230a9be16538e991766f5c";
const dir = mkdtempSync(join(tmpdir(), "monitoria-gateway-contract-"));
try {
  const contract = execFileSync(
    "git",
    ["show", `${ref}:src/onboarding/dual-route/contract.ts`],
    { encoding: "utf8" },
  );
  writeFileSync(join(dir, "contract.ts"), contract);
  writeFileSync(
    join(dir, "verify.ts"),
    `import type {CloudAssistedGateway} from './contract';\nimport {createCloudAssistedGateway} from ${JSON.stringify(resolve("src/cloud-assisted/dual-route-gateway.ts"))};\nconst gateway:CloudAssistedGateway=createCloudAssistedGateway({siteId:'00000000-0000-4000-8000-000000000001',idempotencyKey:'00000000-0000-4000-8000-000000000002'});void gateway;\n`,
  );
  execFileSync(
    process.execPath,
    [
      resolve("node_modules/typescript/bin/tsc"),
      "--noEmit",
      "--strict",
      "--skipLibCheck",
      "--esModuleInterop",
      "--target",
      "ES2022",
      "--module",
      "ESNext",
      "--moduleResolution",
      "bundler",
      "--allowImportingTsExtensions",
      "--types",
      "node",
      "--typeRoots",
      resolve("node_modules/@types"),
      join(dir, "verify.ts"),
    ],
    { stdio: "inherit" },
  );
  console.log(
    `Gateway structurally implements Claude contract at ${ref}; branches remain separate.`,
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
