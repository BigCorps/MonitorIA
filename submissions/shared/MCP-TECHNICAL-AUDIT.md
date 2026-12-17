# Auditoria técnica do servidor MCP compartilhado

Data: 16/12/2026 · Base: `main` @ `827666a4e6268517bda2a373dfacd815f16e30eb` · Servidor em produção: `MonitorIA` 1.3.0.

Escopo: somente leitura. Nenhum arquivo de `app/`, `src/`, `supabase/` foi alterado. Nenhuma migration, variável, deploy ou escrita em produção.

## Fontes conferidas

| Arquivo | Papel |
|---|---|
| `app/mcp/route.ts` | Fronteira HTTP: descoberta anônima, OAuth obrigatório para todo o resto, CORS, transporte Streamable HTTP stateless |
| `src/mcp/public-discovery.ts` | Lista fechada de métodos anônimos: `initialize`, `notifications/initialized`, `tools/list`, `ping`, `server/discover`; lote misto ou corpo > 64 KiB exige OAuth |
| `src/mcp/auth.ts` | Valida JWT (`getClaims`), `client_id`, audience = `https://monitoria.cam/mcp`, claims `monitoria_mcp=true` e `role=monitoria_mcp_readonly`, allowlist opcional, concessões não revogadas e associação ativa à organização |
| `src/mcp/grants.ts` | `organization_id` só dentre as autorizadas; obrigatório com mais de uma |
| `src/mcp/server.ts` / `constants.ts` | 17 ferramentas, mesmas annotations, `_meta.securitySchemes=[oauth2]`, defesa em profundidade sem contexto |
| `src/mcp/contracts.ts` | Schemas zod: UUID, ISO 8601, limites (`limit` ≤ 100; evidência ≤ 12) |
| `src/mcp/data.ts`, `operation-patterns.ts`, `routines.ts`, `processes.ts` | Consultas, envelope, auditoria `mcp_tool_audit_logs` (hash dos argumentos) |
| `src/mcp/diagnostics.ts`, `app/api/mcp/diagnostics/route.ts` | Diagnóstico autenticado para o painel |
| `app/.well-known/oauth-protected-resource/mcp/route.ts` | PRM: `resource`, `authorization_servers` (Supabase), escopos OIDC |
| `app/.well-known/openai-apps-challenge/route.ts` | Token de domínio OpenAI vindo de variável (responde 200 em produção) |
| `app/oauth/consent/*`, `app/api/oauth/decision/route.ts` | Consentimento por organização via Supabase OAuth Server |
| `supabase/migrations/20260801230000_mcp_public_v1.sql` | Papel `monitoria_mcp_readonly`, RLS `private.mcp_org_granted`, hook do access token |

## Resultado dos 12 itens

| # | Verificação | Evidência | Resultado |
|---|---|---|---|
| 1 | Inicialização sem credenciais | `initialize` → 200, `serverInfo` MonitorIA 1.3.0 (probe ao vivo) | Atendido |
| 2 | Descoberta das 17 ferramentas sem autenticação | `tools/list` → 17 nomes idênticos a `MCP_PUBLIC_TOOL_NAMES` | Atendido |
| 3 | OAuth exigido para chamadas reais | `tools/call` sem token → 401 + `WWW-Authenticate: Bearer resource_metadata=…`; `resources/list` → 401; lote `tools/list`+`tools/call` → 401 | Atendido |
| 4 | Token ausente, inválido ou expirado | Ausente → `missing_bearer_token`; inválido → `invalid_oauth_token` (ao vivo). Expirado: `getClaims` verifica assinatura e `exp` (código); não testado ao vivo por exigir token real | Atendido (expirado: por código) |
| 5 | Isolamento entre organizações | `resolveOrganizationId` + associação revalidada a cada requisição + RLS `mcp_org_granted(organization_id)` no papel dedicado | Atendido por código/migration; teste ponta a ponta com duas contas pendente (requer contas de teste) |
| 6 | Revogação | `mcp_oauth_grants.revoked_at` consultado a cada requisição; revogação interrompe novas consultas mesmo com token válido. Produção: 11 clientes ativos, **0 revogações registradas** | Atendido por código; **nunca exercido em produção** — incluir no roteiro de homologação |
| 7 | audience / resource / issuer | PRM `resource=https://monitoria.cam/mcp`; issuer `https://xwejfayeackbrilipgrj.supabase.co/auth/v1` idêntico no metadata; `aud` canonizado e comparado | Atendido |
| 8 | Respostas estruturadas e schemas | Envelope `schema_version 1.0` em `structuredContent` + texto; schemas de entrada zod válidos; **nenhuma ferramenta declara `outputSchema`** | Atendido; ver observação T2 |
| 9 | Annotations | Todas: `title`, `readOnlyHint=true`, `destructiveHint=false`, `idempotentHint=true`, `openWorldHint=false` (contas privadas delimitadas) | Atendido |
| 10 | Operações ocultas / escrita | Papel com `SELECT` em 27 tabelas e `INSERT` somente em `mcp_tool_audit_logs` (consulta somente leitura em produção). Nenhuma ferramenta muda estado externo | Atendido (a auditoria é efeito colateral interno, não ação do usuário) |
| 11 | Evidências temporárias | `createSignedUrl` com TTL 60–900 s (padrão 300); só via `get_evidence` ou `include_evidence=true` | Atendido |
| 12 | Compatibilidade OpenAI e Anthropic | Streamable HTTP, OAuth 2.1 + PKCE S256 + DCR (`registration_endpoint`), refresh token, tool names ≤ 64, annotations completas. CIMD **não** anunciado | Atendido para ambos (DCR) |

## Descoberta pública ≠ acesso público

A descoberta anônima expõe apenas metadados de protocolo (nome do servidor, instruções e schemas). Nenhum dado de organização, câmera ou pessoa é acessível sem um token emitido para `https://monitoria.cam/mcp`, com o claim de papel dedicado e concessão ativa para a organização.

## Observações e divergências (não corrigidas nesta tarefa)

| ID | Observação | Impacto | Encaminhamento |
|---|---|---|---|
| T1 | `get_event_details` devolve `select *` de `event_people` e `event_vehicles`, incluindo `local_track_id`, descritores de aparência (`appearance`: roupa, cabelo, barba, óculos, silhueta), `role` e campos internos | Minimização (OpenAI: “remove internal identifiers”; Anthropic: privacidade de terceiros) | `BACKEND-CHANGES-REQUIRED.md` B2 |
| T2 | Sem `outputSchema`; o mesmo envelope JSON vai em `content[0].text` e em `structuredContent` (≈ 2× tokens) | Eficiência de tokens (Anthropic §5) | B4 (opcional, contrato preservado) |
| T3 | `safeTool` fixa `https://monitoria.cam/...` no `_meta["mcp/www_authenticate"]`, enquanto o resto usa `MCP_PUBLIC_BASE_URL` | Só afeta previews sem a variável | B5 (baixa) |
| T4 | `get_evidence` devolve `signedError.message` bruto em `unavailable_reason` | Mensagem técnica ao cliente | B5 (baixa) |
| T5 | `code_challenge_methods_supported` inclui `plain` além de `S256` | Clientes OpenAI/Claude usam S256; `plain` é configuração do Supabase | Registrado; sem ação no MCP |
| T6 | `docs/INTEGRACAO-MCP-E-ASSISTENTE.md` ainda cita “14 ferramentas congeladas” e trata a marca no masculino | Documentação desatualizada | Atualizar em tarefa de documentação |
| T7 | Pesquisa por texto em `search_events` + `has_people` e continuidade de pessoas permitem localizar aparições prováveis de alguém por aparência | Ponto central da revisão Anthropic | `claude/POLICY-COMPLIANCE.md` |
| T8 | Página de suporte em produção exibia texto provisório e nenhum contato | **Resolvido** — F1 publicado em `ade25e4` (16/12/2026) | `FRONTEND-CHANGES-REQUIRED.md` F1 |

## Testes executados

- `node --import tsx --test test/mcp-*.test.ts test/assistant-mcp-guidance.test.ts test/mcp-directory-submissions.test.ts` — ver `CROSS-PLATFORM-VALIDATION.md`.
- `python3 -I submissions/scripts/probe_mcp_public.py` — saída registrada em `CROSS-PLATFORM-VALIDATION.md`.
- Consultas SQL somente leitura em produção (contagens e privilégios; nenhum dado pessoal lido).
