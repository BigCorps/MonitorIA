import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(path, "utf8");

test("Avisos does not expose provider setup or internal diagnostics in the customer screen", () => {
  const panel = read("app/dashboard/avisos/push-panel.tsx");
  const page = read("app/dashboard/avisos/page.tsx");
  assert.doesNotMatch(panel, /Assinatura OneSignal|Identificador desta assinatura|Vínculo com sua conta|Permissão do navegador|PROXIMAS FASES|PRÓXIMAS FASES|Canais planejados|Ainda não preparado|preparar o Push|SDK|Histórico de avisos ainda indisponível/);
  assert.doesNotMatch(page, /Ambiente em homologação|estrutura de dados|Configuração aguardando ativação|Envios seguem bloqueados nesta fase/);
  assert.match(panel, /if \(!available && !hasDevice && !protect\) return null;/);
  assert.match(panel, /Ativar neste aparelho/);
  assert.match(panel, /Desativar neste aparelho/);
  assert.match(panel, /identificadores necessários pelo serviço de entrega/);
  assert.match(page, /Nenhum aviso processado ainda/);
});

test("Push opt-in UI never bypasses server configuration or dispatch gates", () => {
  const panel = read("app/dashboard/avisos/push-panel.tsx");
  const server = read("src/avisos/push-server.ts");
  const conf = read("src/avisos/push-config.ts");
  assert.match(panel, /config\?\.registrationEnabled === true/);
  assert.match(panel, /browserPushController\(\)\.prepare\(consent\)/);
  assert.match(panel, /browserPushController\(\)\.revoke\(\)/);
  assert.match(server, /MONITORIA_WEB_PUSH_ENROLLMENT_ENABLED === "true"/);
  assert.match(server, /MONITORIA_PUSH_IDENTITY_SECRET/);
  assert.match(conf, /AVISOS_DELIVERY_ENABLED = false/);
});

test("device notification card is first in Standard and VIP dashboards", () => {
  const page = read("app/dashboard/avisos/page.tsx");
  const panel = read("app/dashboard/avisos/push-panel.tsx");
  const position = page.indexOf("<AvisosPushPanel pilotReady={workspace.pilotReady}/>");
  assert.ok(position > page.indexOf("</header>"));
  assert.ok(position < page.indexOf("styles.overview"));
  assert.ok(position < page.indexOf("<h2>Créditos e recargas</h2>"));
  assert.match(panel, /a assinatura Push deste aparelho ainda não foi confirmada/);
  assert.doesNotMatch(panel, /Confira a permissão deste navegador e tente novamente/);
});

test("expired or missing local Push consent shows an opt-in path, not impossible confirmation", () => {
  const panel = read("app/dashboard/avisos/push-panel.tsx");
  assert.match(panel, /const \[hasConsent, setHasConsent\] = useState\(false\)/);
  assert.match(panel, /const preparing = \[[^\]]+\]\.includes\(state\.phase\) \|\| \(!hasConsent && state\.phase !== "unavailable"\)/);
  assert.match(panel, /const needsConfirmation = !verified && !busy && !state\.failureCode && hasConsent &&/);
  assert.match(panel, /const needsPermission = hasConsent &&/);
  assert.match(panel, /if \(!rememberedPushConsent\(\)\) \{ setHasConsent\(false\); return; \}/);
  assert.match(panel, /await browserPushController\(\)\.prepare\(consent\)/);
  assert.match(panel, /push_consent_not_saved/);
  assert.match(panel, /PUSH_CONTEXT_EVENT/);
});

