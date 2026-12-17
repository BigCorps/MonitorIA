# MonitorIA MCP — revisão pública F1–F5 (16/12/2026)

Base: `827666a4e6268517bda2a373dfacd815f16e30eb` da main.
Branch: `fix/monitoria-mcp-directory-frontend`. Revisão em PR próprio, sem merge ou publicação manual.
O PR #332 (pacotes e materiais de submissão) é referência somente leitura.

| Item | Implementação |
| --- | --- |
| F1 — P0 | Suporte público: contatos institucionais vindos de app-config, instruções, revogação, links e alerta de segredos. Sem SLA ou horário inventado. |
| F2 — P0 | Visibilidade de pessoas filmadas, responsabilidades, modelo de aviso, limites e destinatários. Mantém os três cards e todas as capacidades. |
| F3 — P1 | OpenAI e Anthropic, categorias operacionais efetivamente retornadas, direitos, aviso aos envolvidos; retenções existentes mantidas. Esclarece que detalhes de evento também podem incluir evidência sob solicitação explícita. |
| F4 — P1 | Mensagens genéricas no consentimento e visibilidade dos dados, com os mesmos campos, botões, escopos, lógica e organizações. Os dois parágrafos de erro usam a classe de texto existente para contraste. |
| F5 — P2 | Uso responsável e responsabilidades; correção de gênero nos termos MCP e geral. |

## Conferência de contrato

- `src/mcp/constants.ts` e `server.ts`: 17 ferramentas públicas, leitura e OAuth; não foram modificados.
- `src/mcp/data.ts`: detalhes de evento retornam `event_people`, `event_vehicles`, observações, metadados de revisão, contagens, confiança e evidência quando solicitada via `include_evidence`. Os identificadores locais distinguem aparições no mesmo acontecimento (hardening histórico), não são identidade civil.
- `src/contracts/person-memory.ts` e migrations existentes de continuidade: descritores visuais não biométricos. O §5 da política anterior já descrevia a classificação visual ampla experimental e seus limites; essa regra permanece.
- `src/mcp/operation-patterns.ts`: consulta a projeção de padrões aprovados da equipe; o nome atribuído pode conter informação pessoal, conforme a auditoria em #332.
- `/aviso-de-monitoramento` e `src/customer-service/policy.ts`: modelo público e materiais opcionais disponíveis à organização. Não há certificação de entrega dos avisos ou de consentimento.
- `/privacidade` e `/retencao`: preservados os prazos de origem, 90 dias do registro MCP e URLs temporárias preexistentes na política específica. O endereço de revogação é o fluxo já existente em `/dashboard/profile/mcp-connections`.

## Validação

Fonte obtida via GitHub com SHA fixo. Checkout local parcial do recorte MCP e das páginas; dependências instaladas com `npm ci` usando o package-lock canônico, Node 24 do executor (CI usa Node 22).

- Base: `node --import tsx --test test/mcp-*.test.ts` — 26/26.
- Alterações: mesmo comando — 33/33, inclusive os quatro testes solicitados, descoberta pública, protocolo sem contexto autenticado e sete testes adicionais.
- TypeScript: `npx tsc --noEmit -p tsconfig.mcp-local.json` — 0 erros com o lockfile canônico; configuração temporária restrita às páginas afetadas, testes MCP e suas dependências. Não equivale ao check integral do repositório; o workflow Validate Web App do PR cobre o check integral e a suíte geral.
- Comparação dos arquivos: código de autorização (incluindo efeito/redirect e seleção), API OAuth, arquivos MCP e Supabase consultados idênticos; nenhuma migration, ferramenta, schema, token, cookie, permissão ou regra operacional alterada.
- Busca regressiva de gênero aplicada aos arquivos alterados; nenhuma ocorrência indevida.

### Validação visual e acessibilidade

Servidor Next local isolado, páginas reais e CSS real: documentação MCP, suporte, privacidade, termos e aviso responderam 200 sem autenticação e sem dados de clientes. O servidor de desenvolvimento foi interrompido pelo alerta de dependência Next.js já presente na base. A validação responsiva complementar foi feita com os componentes reais e CSS compilado em fixture local React/Chromium, fonte de fallback e dados fictícios no consentimento, sem chamadas de autenticação. Não é um deploy nem uma prova de OAuth real.

- 18/18 verificações das páginas MCP e dos estados consentimento/expirado em 1440, 390 e 320 px, sem rolagem horizontal.
- Foco de teclado perceptível nos links do suporte nas três larguras, contatos e links de documentação presentes, seleção de organizações funcional na fixture sem submeter autorização.
- O aviso externo, página preexistente não alterada, respondeu 200 e foi inspecionado. Em 320 px há overflow preexistente do modelo de impressão; em 390 e 1440 px não houve overflow. Fora do escopo desta revisão.
- A validação com a fonte real, layout completo, sessão real e domínio de produção continua pendente de autorização de Preview/deploy e verificação correspondente.

### Pendência independente de segurança

O próprio `npm audit --omit=dev` do lockfile da base informou cinco alertas (2 moderados, 3 altos) na árvore de dependências, incluindo Next.js 16.4.1. O audit indicou 16.5.2 como versão de correção para Next. Nenhuma dependência foi alterada aqui; não inferir explorabilidade da aplicação a partir apenas do audit. Abrir revisão dedicada e homologar atualização antes de promover, sem misturar com F1–F5.

## Depois da autorização

1. Aguardar e conferir Validate Web App, comparar eventuais falhas de CI com a mesma base; validar no Preview conforme fluxo do projeto.
2. Após merge/deploy expressamente autorizado, abrir sem login: /integrations/monitoria-mcp, /integrations/monitoria-mcp/support, /integrations/monitoria-mcp/privacy, /integrations/monitoria-mcp/terms e /aviso-de-monitoramento. Confirmar HTTP 200, links de e-mail/WhatsApp, textos e responsividade.
3. Em conta de teste autorizada, executar consentimento ChatGPT e Claude, selecionar apenas a organização de teste, negar/autorizar e revogar pelo fluxo existente; confirmar que não há mudança de escopo ou ferramenta.
4. Após publicação efetiva, rodar `python3 -I submissions/scripts/probe_mcp_public.py` a partir da branch que contém o script do PR #332. O probe de produção não foi executado para alegar validação desta versão.

**B1 e F6 não implementados**; B2–B4 também não foram alterados. Transparência não equivale a atestação, autorização jurídica de terceiros nem aprovação de diretório. Não usar a resposta §A do material Anthropic antes das condições nele descritas. O suporte da OpenAI ainda precisa tratar o MCP migrado e confirmar o formato de manifesto; atualizar os checklists do PR #332 pelo agente responsável após o deploy real, sem alegar aprovação ou reenviar pacotes automaticamente.
