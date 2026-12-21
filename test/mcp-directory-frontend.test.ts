import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const publicPage = read("app/integrations/monitoria-mcp/page.tsx");
const support = read("app/integrations/monitoria-mcp/support/page.tsx");
const privacy = read("app/integrations/monitoria-mcp/privacy/page.tsx");
const terms = read("app/integrations/monitoria-mcp/terms/page.tsx");
const consent = read("app/oauth/consent/oauth-consent-client.tsx");
const consentPage = read("app/oauth/consent/page.tsx");

test("F1: suporte sem texto provisório, com os quatro contatos oficiais", () => {
  assert.match(support, /Suporte à integração da MonitorIA/);
  for (const setting of ["legalEmail", "privacyEmail", "securityEmail"]) {
    assert.ok(support.includes("mailto:${appConfig.legal." + setting + "}"));
    assert.ok(support.includes("{appConfig.legal." + setting + "}"));
  }
  assert.match(support, /href=\{appConfig\.whatsappUrl\}/);
  assert.match(support, /Não envie senhas, tokens de autenticação, credenciais de câmeras ou links temporários de evidências/);
  assert.match(support, /horário aproximado, a ferramenta utilizada e a mensagem de erro/);
  assert.match(support, /Perfil e empresa → Conexões MCP/);
  assert.doesNotMatch(support, /substitua este parágrafo|antes da publicação|dois dias úteis|2 dias úteis|wa\.me\/|@bigcorps\.com\.br|<form/i);
});

test("F2: documentação preserva capacidades e esclarece avisos e limites", () => {
  for (const term of ["ChatGPT", "Claude", "Pessoas nas imagens e privacidade",
    "funcionários, clientes, prestadores de serviço", "visitantes",
    "Continuidade de pessoas e veículos", "Somente leitura", "Autorização por empresa",
    "Evidência sob demanda", "não verifica automaticamente", "reconhecimento facial",
    "identificação civil", "probabilísticas", "vigilância", "perseguição",
    "rastreamento individual não", "não substituem o consentimento"]) {
    assert.ok(publicPage.includes(term), term);
  }
  assert.match(publicPage, /resultados autorizados de cada\s+consulta são enviados à plataforma escolhida/);
});

test("F3: política declara categorias retornadas e destinatários OpenAI e Anthropic", () => {
  for (const term of ["ChatGPT", "OpenAI", "Claude", "Anthropic", "estados de portas, portões",
    "contagens prováveis de pessoas", "continuidade visual probabilística", "roupa",
    "cabelo", "barba", "óculos", "silhueta", "acessórios e objetos carregados",
    "papéis operacionais prováveis", "funcionário, cliente, visitante", "entregador",
    "nome atribuído", "faixa etária probabilística", "Evidências visuais",
    "Pessoas que aparecem nas imagens", "identificadores locais",
    "não certificam a conformidade", "organização responsável pelo"]) {
    assert.ok(privacy.includes(term), term);
  }
  assert.match(privacy, /quando a conexão é feita pelo Claude, os\s+dados retornados pela ferramenta são entregues à Anthropic/i);
  assert.match(privacy, /não transfere o histórico completo das conversas/);
  assert.match(privacy, /consulta de detalhes que permita incluir evidências/);
  assert.match(privacy, /mailto:\$\{appConfig\.legal\.privacyEmail\}/);
  assert.match(privacy, /Última atualização: 16 de dezembro de 2026/);
});

test("F1–F5: destinos de documentação, políticas e revogação existem no app", () => {
  const root = new URL("../app/", import.meta.url);
  for (const path of ["integrations/monitoria-mcp", "integrations/monitoria-mcp/privacy",
    "integrations/monitoria-mcp/terms", "integrations/monitoria-mcp/support",
    "aviso-de-monitoramento", "privacidade", "retencao", "termos",
    "dashboard/profile/mcp-connections"]) {
    assert.ok(existsSync(new URL(`${path}/page.tsx`, root)), path);
  }
  for (const source of [publicPage, support, consent]) {
    for (const route of ["/integrations/monitoria-mcp/privacy", "/integrations/monitoria-mcp/terms"]) {
      assert.ok(source.includes(`href="${route}"`), route);
    }
  }
  for (const source of [publicPage, privacy, terms]) {
    assert.match(source, /href="\/aviso-de-monitoramento"/);
  }
});

test("F4: textos multiplataforma, transparência e mesmos controles OAuth", () => {
  for (const source of [consent, consentPage]) assert.doesNotMatch(source, /ChatGPT/);
  assert.match(consent, /aplicativo de inteligência artificial/);
  assert.match(consentPage, /aplicativo de inteligência artificial que deseja utilizar/);
  assert.match(consent, /As imagens podem mostrar pessoas que não utilizam\s+a MonitorIA/);
  assert.match(consent, /descrições probabilísticas de pessoas e veículos/);
  assert.match(consent, /evidências visuais disponíveis por links temporários/);
  assert.match(consent, /<form action="\/api\/oauth\/decision" method="post">/);
  assert.equal((consent.match(/<input\b/g) ?? []).length, 2);
  assert.match(consent, /type="hidden" name="authorization_id" value=\{authorizationId\}/);
  assert.match(consent, /type="checkbox" name="organization_ids"\s+value=\{organization\.id\} defaultChecked/);
  assert.match(consent, /name="decision" value="deny"/);
  assert.match(consent, /name="decision" value="approve"[\s\S]*?disabled=\{!organizations\.length\}/);
});

test("F5: termos e responsabilidade pela informação dos titulares", () => {
  assert.match(terms, /A MonitorIA MCP não deve ser usada/);
  assert.match(read("app/termos/page.tsx"), /A MonitorIA\.cam é fornecida/);
  for (const term of ["vigilância oculta", "perseguição", "rastreamento individual não autorizado",
    "identificação civil", "reconhecimento facial", "decisão automática de alto impacto",
    "avaliação de desempenho ou medida disciplinar", "informar as pessoas",
    "estabelecer acesso restrito", "obter consentimento", "atender solicitações dos titulares"]) {
    assert.ok(terms.includes(term), term);
  }
});

test("Não anuncia perfil B1 inexistente nem consentimento comprovado", () => {
  for (const source of [publicPage, support, privacy, terms, consent, consentPage]) {
    assert.doesNotMatch(source, /data_profile|people_notice_attested|people_data_not_enabled|agregad[oa]s? por padrão|consentimento (?:já )?comprovado|todas as pessoas consentiram/i);
  }
});

test("Claude: conexão oficial direta no dashboard e na página pública", () => {
  const guide = read("app/dashboard/profile/mcp-connections/mcp-connection-guide.tsx");
  const claude = guide.slice(guide.indexOf('id: "claude" as const'), guide.indexOf('id: "cursor" as const'));
  assert.ok(claude.includes('href: "https://claude.ai/directory/monitoria"'));
  assert.match(claude, /Conector oficial no diretório do Claude/);
  assert.match(claude, /autorize o acesso/);
  assert.doesNotMatch(claude, /Add custom connector|settings\/connectors|credenciais estáticas/);
  assert.doesNotMatch(guide, /TESTE PRIVADO|styles\.availableBadge/);
  assert.match(guide, /platform\.id !== "claude" && \(/);
  assert.match(guide, /platform\.id === "claude" \? "Conectar ao Claude"/);
  assert.match(publicPage, /href="https:\/\/claude\.ai\/directory\/monitoria"/);
  assert.match(publicPage, /Conectar ao Claude/);
  assert.match(publicPage, /Não é necessário copiar a URL/);
  assert.match(guide, /https:\/\/chatgpt\.com/);
  assert.match(guide, /https:\/\/cursor\.com\/settings/);
  assert.match(publicPage, /https:\/\/monitoria\.cam\/mcp/);
});

test("Conexões MCP apresenta todas as ferramentas do catálogo público", () => {
  const guide = read("app/dashboard/profile/mcp-connections/mcp-connection-guide.tsx");
  const constants = read("src/mcp/constants.ts");
  const names = [...constants.matchAll(/^\s+"([a-z_]+)",$/gm)].map((match) => match[1]);
  assert.equal(names.length, 17);
  const descriptions = guide.slice(guide.indexOf("const toolDescriptions ="), guide.indexOf("const iconSvgStyle"));
  const listed = [...descriptions.matchAll(/^  ([a-z_]+): \{/gm)].map((match) => match[1]);
  assert.deepEqual(listed, names);
  assert.match(guide, /MCP_PUBLIC_TOOL_NAMES\.length\} ferramentas disponíveis/);
  assert.match(guide, /MCP_PUBLIC_TOOL_NAMES\.map\(/);
  assert.doesNotMatch(guide, /TESTE PRIVADO|HOMOLOGAÇÃO|14 ferramentas|Roteiro depois da conexão/);
});
