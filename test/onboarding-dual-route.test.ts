import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CLOUD_ASSISTED_STATES,
  CLOUD_SYSTEM_KINDS,
  ONBOARDING_DUAL_ROUTE_CONTRACT_VERSION,
  ONBOARDING_ROUTES,
  type CloudAssistedIntake,
} from "../src/onboarding/dual-route/contract";
import {
  isOnboardingDualRouteEnabled,
  isOnboardingDualRoutePreviewEnabled,
} from "../src/onboarding/dual-route/flag";
import {
  buildCloudHandoffMessage,
  clampCameraCount,
  containsSensitiveData,
  createEmptyCloudIntake,
  diagnoseCloudIntake,
  validateCloudIntake,
} from "../src/onboarding/dual-route/intake";
import { createConversationHandoffGateway } from "../src/onboarding/dual-route/gateway";
import { resolveCloudTimeline } from "../src/onboarding/dual-route/timeline";
import { routeOptions, systemKindOptions, trialClockNotice } from "../src/onboarding/dual-route/copy";

const read = (path: string) => readFileSync(path, "utf8");

const intake = (patch: Partial<CloudAssistedIntake> = {}): CloudAssistedIntake => ({
  ...createEmptyCloudIntake(3),
  systemKind: "dvr_nvr",
  brand: "Intelbras",
  ...patch,
});

const snapshot = (state: (typeof CLOUD_ASSISTED_STATES)[number]) => ({
  contractVersion: ONBOARDING_DUAL_ROUTE_CONTRACT_VERSION,
  state,
  updatedAt: "2026-11-14T12:00:00.000Z",
});

/* ——— Feature flag ——— */

test("dual-route flag is OFF unless explicitly 'true'", () => {
  assert.equal(isOnboardingDualRouteEnabled(undefined), false);
  assert.equal(isOnboardingDualRouteEnabled(""), false);
  assert.equal(isOnboardingDualRouteEnabled("1"), false);
  assert.equal(isOnboardingDualRouteEnabled("yes"), false);
  assert.equal(isOnboardingDualRouteEnabled("true"), true);
  assert.equal(isOnboardingDualRouteEnabled(" TRUE "), true);
});

test("visual preview never opens in Vercel production", () => {
  assert.equal(isOnboardingDualRoutePreviewEnabled("true", "production"), false);
  assert.equal(isOnboardingDualRoutePreviewEnabled("true", "preview"), true);
  assert.equal(isOnboardingDualRoutePreviewEnabled(undefined, "preview"), false);
  assert.equal(isOnboardingDualRoutePreviewEnabled("true", undefined), true);
});

/* ——— Contrato ——— */

test("contract exposes the two routes and the six ways to see cameras", () => {
  assert.deepEqual([...ONBOARDING_ROUTES], ["local_computer", "cloud_assisted"]);
  assert.deepEqual([...CLOUD_SYSTEM_KINDS], [
    "dvr_nvr", "vms", "app_camera", "cloud_recording", "direct_connection", "unknown",
  ]);
  assert.deepEqual([...CLOUD_ASSISTED_STATES], [
    "diagnosis", "requested", "connecting", "first_image", "ready", "incompatible",
  ]);
  assert.equal(routeOptions.local_computer.title, "Tenho um computador no local");
  assert.equal(routeOptions.cloud_assisted.title, "Não tenho computador / Uso sistema de monitoramento");
  assert.equal(systemKindOptions.unknown.title, "Não sei");
});

/* ——— Dados sensíveis ——— */

test("sensitive data detector blocks credentials, network addresses and video links", () => {
  for (const value of [
    "senha: 123456",
    "Senha é admin123",
    "usuario=admin",
    "login: loja",
    "rtsp://admin:1234@192.168.0.10:554/stream",
    "http://meudvr.ddns.net",
    "o IP é 192.168.1.108",
    "meudvr.ddns.net:8000",
    "código de verificação ABCDEF",
    "token=abc",
  ]) {
    assert.equal(containsSensitiveData(value), true, value);
  }
});

test("sensitive data detector accepts ordinary equipment notes", () => {
  for (const value of [
    "MHDX 1104",
    "DS-7104HGHI-F1",
    "Esqueci a senha do DVR",
    "O aparelho fica perto do roteador",
    "Abrimos às 08:00 e fechamos às 18:30",
    "Intelbras iMHDX 3008",
    "Mibo",
  ]) {
    assert.equal(containsSensitiveData(value), false, value);
  }
});

test("validation refuses any field that looks like a credential", () => {
  const result = validateCloudIntake(intake({ notes: "senha: 1234", model: "192.168.0.20" }));
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.errors.notes);
    assert.ok(result.errors.model);
  }
});

test("validation normalizes count and requires a typed brand for 'other'", () => {
  assert.equal(clampCameraCount(0), 1);
  assert.equal(clampCameraCount(999), 64);
  assert.equal(clampCameraCount("abc"), 1);
  const other = validateCloudIntake(intake({ brand: "other", brandOther: "" }));
  assert.equal(other.ok, false);
  const ok = validateCloudIntake(intake({ cameraCount: 200, model: "  MHDX   1104 " }));
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.intake.cameraCount, 64);
    assert.equal(ok.intake.model, "MHDX 1104");
  }
  assert.equal(validateCloudIntake({ ...intake(), systemKind: "p2p" as never }).ok, false);
});

/* ——— Diagnóstico ——— */

test("diagnosis never starts the trial clock", () => {
  for (const kind of CLOUD_SYSTEM_KINDS) {
    for (const brand of ["Intelbras", "unknown"]) {
      const diagnosis = diagnoseCloudIntake(intake({ systemKind: kind, brand }));
      assert.equal(diagnosis.startsTrialClock, false, `${kind}/${brand}`);
    }
  }
  assert.match(trialClockNotice, /não começa agora/);
  assert.match(trialClockNotice, /24 horas/);
  assert.match(trialClockNotice, /60 minutos/);
});

test("app and cloud cameras are never promised as compatible", () => {
  for (const kind of ["app_camera", "cloud_recording", "vms", "unknown"] as const) {
    const diagnosis = diagnoseCloudIntake(intake({ systemKind: kind, brand: "Intelbras" }));
    assert.notEqual(diagnosis.outcome, "likely_compatible", kind);
  }
  assert.equal(diagnoseCloudIntake(intake({ brand: "unknown" })).outcome, "needs_review");
  assert.equal(diagnoseCloudIntake(intake()).outcome, "likely_compatible");
});

/* ——— Solicitação sem backend ——— */

test("handoff message carries only non-sensitive answers", () => {
  const message = buildCloudHandoffMessage(
    intake({ model: "MHDX 1104", cameraCount: 5, notes: "fica no escritório" }),
    "Loja do centro",
  );
  assert.match(message, /Marca: Intelbras/);
  assert.match(message, /Modelo: MHDX 1104/);
  assert.match(message, /Quantidade de câmeras: 5/);
  assert.match(message, /Local: Loja do centro/);
  assert.match(message, /à MonitorIA/);
  assert.equal(containsSensitiveData(message), false);
});

test("conversation gateway accepts no credentials, stores nothing and reports no fake status", async () => {
  const gateway = createConversationHandoffGateway({ whatsappNumber: "55 11 92682-8418", siteName: "Loja" });
  assert.equal(gateway.acceptsCredentials, false);
  assert.equal(await gateway.getStatus(), null);
  const ok = await gateway.submit(intake());
  assert.equal(ok.kind, "handoff");
  if (ok.kind === "handoff") assert.match(ok.url, /^https:\/\/wa\.me\/5511926828418\?text=/);
  const rejected = await gateway.submit(intake({ notes: "senha: 1234" }));
  assert.equal(rejected.kind, "rejected");
});

/* ——— Estados reais ——— */

test("without a service answer only the local diagnosis can be marked done", () => {
  const before = resolveCloudTimeline(null, false);
  assert.deepEqual(before.steps.map((step) => step.status), ["current", "pending", "pending", "pending", "pending"]);
  const after = resolveCloudTimeline(null, true);
  assert.deepEqual(after.steps.map((step) => step.status), ["done", "current", "pending", "pending", "pending"]);
  assert.equal(after.canChooseTrial, false);
});

test("service states map to the timeline and only 'ready' unlocks the trial choice", () => {
  const requested = resolveCloudTimeline(snapshot("requested"), true);
  assert.deepEqual(requested.steps.map((step) => step.status), ["done", "done", "current", "pending", "pending"]);
  const connecting = resolveCloudTimeline(snapshot("connecting"), true);
  assert.deepEqual(connecting.steps.map((step) => step.status), ["done", "done", "done", "current", "pending"]);
  assert.equal(connecting.canChooseTrial, false);
  const firstImage = resolveCloudTimeline(snapshot("first_image"), true);
  assert.deepEqual(firstImage.steps.map((step) => step.status), ["done", "done", "done", "done", "current"]);
  assert.equal(firstImage.canChooseTrial, false);
  const ready = resolveCloudTimeline(snapshot("ready"), true);
  assert.ok(ready.steps.every((step) => step.status === "done"));
  assert.equal(ready.canChooseTrial, true);
  const incompatible = resolveCloudTimeline(snapshot("incompatible"), true);
  assert.equal(incompatible.incompatible, true);
  assert.equal(incompatible.canChooseTrial, false);
});

/* ——— Regressão de fonte ——— */

const firstRunSetup = read("app/dashboard/first-run-setup.tsx");
const chooser = read("app/dashboard/onboarding-dual-route/dual-route-chooser.tsx");
const assistant = read("app/dashboard/onboarding-dual-route/cloud-assistant.tsx");
const timeline = read("app/dashboard/onboarding-dual-route/cloud-status-timeline.tsx");
const copy = read("src/onboarding/dual-route/copy.ts");
const css = read("app/dashboard/onboarding-dual-route/dual-route.module.css");
const dualRouteSources = [
  chooser,
  assistant,
  timeline,
  copy,
  read("src/onboarding/dual-route/contract.ts"),
  read("src/onboarding/dual-route/intake.ts"),
  read("src/onboarding/dual-route/gateway.ts"),
  read("src/onboarding/dual-route/timeline.ts"),
  read("src/onboarding/dual-route/flag.ts"),
];

test("local computer route keeps installer, pairing code and discovery intact", () => {
  assert.match(firstRunSetup, /<InstallerPlatformActions \/>/);
  assert.match(firstRunSetup, /<SitePairingCode \/>/);
  assert.match(firstRunSetup, /<DiscoveryPanel[\s\S]*onboarding[\s\S]*hasAgent=\{agentPaired\}/);
  assert.match(firstRunSetup, /Instale a MonitorIA no computador da loja/);
  assert.match(firstRunSetup, /Testar com uma gravação/);
  assert.match(chooser, /data-testid="local-route">\{localRoute\}/);
});

test("onboarding dá prioridade à câmera ao vivo e mantém alternativas visíveis", () => {
  assert.match(firstRunSetup, /Conecte sua primeira câmera e comece o teste grátis/);
  assert.match(firstRunSetup, /RECOMENDADO · TESTE COM CÂMERA AO VIVO/);
  assert.match(firstRunSetup, /ALTERNATIVA · SEM INSTALAÇÃO/);
  assert.match(firstRunSetup, /Quero conectar minha câmera ao vivo/);
  assert.ok(
    firstRunSetup.indexOf("styles.connectGrid") < firstRunSetup.indexOf("styles.recordingStartCard"),
    "a instalação deve aparecer antes das gravações",
  );
  assert.match(firstRunSetup, /href="\/dashboard\/recordings"/);
  assert.match(firstRunSetup, /SitePairingCode/);
  assert.match(chooser, /initialRoute \?\? "local_computer"/);
  assert.match(chooser, /data-testid="local-route">\{localRoute\}/);
  assert.match(chooser, /Consultar conexão sem computador/);
  assert.match(chooser, /CloudAssistant/);
  assert.doesNotMatch(chooser, /<div className=\{styles\.routeGrid\}/);
});

test("flag OFF renders the current first access exactly as before", () => {
  assert.match(firstRunSetup, /isOnboardingDualRouteEnabled\(\)/);
  assert.match(
    firstRunSetup,
    /dualRouteEnabled \? \(\s*<DualRouteChooser[\s\S]*?\) : \(\s*localComputerRoute\s*\)/,
  );
});

test("trial choices of 24 hours and 60 minutes remain untouched", () => {
  const commercial = read("app/dashboard/commercial-choice/page.tsx");
  assert.match(commercial, /Experimentar por 24 horas/);
  assert.match(commercial, /Experimentar até 6 câmeras por 60 minutos/);
  assert.match(firstRunSetup, /24 horas com 1 câmera, 60 minutos com até 6 câmeras/);
  assert.match(timeline, /24 horas com 1 câmera ou 60 minutos com até 6 câmeras/);
});

test("dual route front-end permits only the scoped cloud intake, not payment, trial start or Agent dependencies", () => {
  for (const source of dualRouteSources) {
    assert.doesNotMatch(source, /from ["'][^"']*supabase|createAdminClient|server-only|"use server"/i);
    assert.doesNotMatch(source, /commercial-choice\/actions|trial\/.*actions|startTrial|start_trial|choose_standard/i);
    assert.doesNotMatch(source, /billing|infinitepay|checkout|payment/i);
    assert.doesNotMatch(source, /from "@\/agent|from "\.\.\/agent/);
    // The already deployed cloud intake has one scoped first-party POST.
    // All other fetches remain forbidden in this front-end contract.
    const reviewed = source === assistant
      ? source.replace('fetch("/api/onboarding/cloud-assisted", {', 'reviewedCloudIntake({')
      : source;
    assert.doesNotMatch(reviewed, /fetch\(/);
  }
});

/** Texto que o cliente vê: nós de texto JSX e literais de string (sem identificadores). */
function visibleText(source: string): string {
  const parts: string[] = [];
  for (const match of source.matchAll(/>([^<>{}();=&|]+)</g)) parts.push(match[1]);
  for (const match of source.matchAll(/"([^"\n]*)"/g)) parts.push(match[1]);
  return parts.join("\n");
}

test("customer copy avoids terminal, PowerShell, P2P promises and technical jargon", () => {
  const customerFacing = [chooser, assistant, timeline, copy].map(visibleText).join("\n");
  assert.doesNotMatch(customerFacing, /PowerShell|terminal|prompt de comando|cmd\.exe/i);
  assert.doesNotMatch(customerFacing, /P2P/);
  assert.doesNotMatch(customerFacing, /\b(RTSP|ONVIF|snapshot|frame|payload|token|endpoint|polling|x64)\b/);
  assert.doesNotMatch(customerFacing, /\bAgent\b/);
  assert.doesNotMatch(customerFacing, /funciona com qualquer|todas as câmeras|compatível com tudo/i);
  assert.match(customerFacing, /não precisa instalar programas nem digitar comandos/i);
});

test("customer copy never asks for passwords and states the secure-flow rule", () => {
  assert.match(copy, /Não informe senha, usuário, endereço de rede ou código de acesso/);
  assert.doesNotMatch(assistant, /type="password"/);
  assert.doesNotMatch(assistant, /name="(senha|password|usuario|user|ip|porta)"/i);
});

test("MonitorIA stays feminine in the new onboarding copy", () => {
  const all = dualRouteSources.join("\n");
  assert.doesNotMatch(all, /\b(o|do|no|pelo|ao)\s+MonitorIA\b/i);
  assert.match(all, /a equipe da MonitorIA/);
  assert.match(all, /a MonitorIA/i);
});

test("dual route CSS stays responsive down to phone widths", () => {
  assert.match(css, /@media \(max-width: 820px\)[\s\S]*\.routeGrid,[\s\S]*grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(css, /@media \(max-width: 520px\)/);
  assert.match(css, /prefers-reduced-motion/);
});
