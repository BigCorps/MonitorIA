# Validação compartilhada OpenAI + Claude

Data: 16/12/2026 · Base `827666a4`; revalidado sobre `ade25e42` (F1–F5 publicados) · Mesmo servidor `https://monitoria.cam/mcp` para as duas plataformas.

## 1. Testes do repositório

```bash
node --import tsx --test test/mcp-*.test.ts test/assistant-mcp-guidance.test.ts
```

Resultado sobre `ade25e42`: **46/46 aprovados** (36 da `main`, incluindo `test/mcp-directory-frontend.test.ts` da PR #333, + 10 em `test/mcp-directory-submissions.test.ts`, com as três variantes de ZIP e a regra de `type` do `.mcp.json`). `npx tsc --noEmit`: sem erros.
Não executados (fora do escopo, AGENTS.md §9): `npm run build` completo, suítes PDV/Agent, builds Windows/Linux, workflows de release.

## 2. Probe público ao vivo

```bash
python3 -I submissions/scripts/probe_mcp_public.py
```

Somente requisições anônimas; nenhuma ferramenta executada com sucesso; nada gravado.

```text
[ok   ] initialize anônimo                           HTTP 200 {'name': 'MonitorIA', 'version': '1.3.0'}
[ok   ] tools/list = constants.ts                    17 ferramentas; divergência: []
[ok   ] title + readOnly/destructive/openWorld       inconsistentes: []
[ok   ] securitySchemes somente oauth2               sem oauth2: []; com noauth: []
[ok   ] nomes <= 64                                  []
[info ] outputSchema declarado                       0 de 17 (structuredContent é retornado sem outputSchema)
[ok   ] tools/call sem token                         HTTP 401 WWW-Authenticate='Bearer resource_metadata="https://monitoria.cam/.well-known/oauth-protected-resource/mcp"'
[ok   ] tools/call token inválido                    HTTP 401 WWW-Authenticate='Bearer resource_metadata="https://monitoria.cam/.well-known/oauth-protected-resource/mcp"'
[ok   ] lote discovery+call                          HTTP 401
[ok   ] método não listado exige OAuth               resources/list HTTP 401
[ok   ] Protected Resource Metadata                  HTTP 200 resource=https://monitoria.cam/mcp
[ok   ] issuer do servidor de autorização            https://xwejfayeackbrilipgrj.supabase.co/auth/v1
[ok   ] PKCE S256                                    ['S256', 'plain']
[ok   ] DCR registration_endpoint                    https://xwejfayeackbrilipgrj.supabase.co/auth/v1/oauth/clients/register
[ok   ] refresh_token                                ['authorization_code', 'refresh_token']
[info ] CIMD                                         não anunciado (usar DCR)
[info ] token_endpoint_auth_methods                  ['client_secret_basic', 'client_secret_post', 'none']
[ok   ] escopos PRM ⊆ AS                             PRM ['email', 'openid', 'profile'] / AS ['email', 'offline_access', 'openid', 'phone', 'profile']
[ok   ] .mcp.json = metadata OAuth real              idênticos
[ok   ] página site                                  HTTP 200 https://monitoria.cam
[ok   ] página mcp                                   HTTP 200 https://monitoria.cam/integrations/monitoria-mcp
[ok   ] página privacy                               HTTP 200 https://monitoria.cam/integrations/monitoria-mcp/privacy
[ok   ] página terms                                 HTTP 200 https://monitoria.cam/integrations/monitoria-mcp/terms
[ok   ] página support                               HTTP 200 https://monitoria.cam/integrations/monitoria-mcp/support
[ok   ] página aviso                                 HTTP 200 https://monitoria.cam/aviso-de-monitoramento
[ok   ] suporte sem texto provisório                 ok
[ok   ] suporte com contato verificável              
[ok   ] privacidade cita Claude/Anthropic            
[ok   ] página MCP cita Claude                       
[ok   ] página MCP com aviso às pessoas monitoradas  

0 achado(s) bloqueante(s).
```

### Conferência de conteúdo em produção (leitura anônima, 16/12/2026, depois do deploy de `ade25e42`)

| Item | Página | Conferido no texto publicado | Resultado |
|---|---|---|---|
| F1 | `/integrations/monitoria-mcp/support` | “Canais de atendimento”: link de e-mail, WhatsApp oficial, privacidade, segurança; “Não envie senhas…”; “Revogar uma conexão” → Conexões MCP; sem “substitua este parágrafo” | OK |
| F2 | `/integrations/monitoria-mcp` | Seção “Pessoas nas imagens e privacidade”: responsabilidade da organização, aviso, consentimento quando exigido, modelo de aviso, “não verifica automaticamente”, sem reconhecimento facial, sem rastreamento individual, ChatGPT (OpenAI) e Claude (Anthropic) como destinatários; hero cita “ChatGPT, Claude e outros clientes” | OK |
| F3 | `/integrations/monitoria-mcp/privacy` | Claude/Anthropic e ChatGPT/OpenAI; “descritores visuais”, “papéis operacionais prováveis”, “Padrões habituais da equipe”, faixa etária probabilística; seção “Pessoas que aparecem nas imagens”; “Última atualização: 16 de dezembro de 2026” | OK |
| F4 | `/oauth/consent` | Mensagem pública de solicitação inválida genérica (“…a partir do aplicativo de inteligência artificial…”). A tela autenticada só foi conferida no código (`ade25e42`) | OK parcial — conferir num fluxo real |
| F5 | `/integrations/monitoria-mcp/terms`, `/termos` | Sem “não deve ser usado”/“é fornecido”; usos proibidos incluem vigilância | OK |
| Domínio OpenAI | `/.well-known/openai-apps-challenge` | HTTP 200 | OK |

Os três e-mails institucionais (`legalEmail`, `privacyEmail`, `securityEmail`) apontam hoje para o mesmo endereço em `src/lib/app-config.ts`; não é um bloqueio.

## 3. Build do pacote OpenAI

```bash
python3 -I submissions/scripts/build_openai_package.py --check-only
```

Usa `openai/original/` como fonte de identidade e reproduz as três variantes (mesmos SHA-256 de `artifacts/SHA256SUMS`, revalidado sobre `ade25e42`):

```text
OK monitoria-openai-plugin-1.0.3-minimal-http.zip sha256=3972c6e7add9edfc29c6cc2ace2c599261727c31ab7e86242d28e8a7015388b1 bytes=2179 altera=[mcpServers, version]
OK monitoria-openai-plugin-1.0.3-transparency-http.zip sha256=fe3a7af22d3cd6c11f3084e2b50ac7b4efc4ba08b51f99db719c5858103e32bc bytes=2732 altera=[extensions.com.openai.publication.release_notes, interface.longDescription, mcpServers, version]
OK monitoria-openai-plugin-1.0.3-minimal-notype.zip sha256=6b3510afef42d84097632aa177ee67d79a903ffc4c1d48434fc290731639d8e1 bytes=2177 altera=[mcpServers, version]
```

Ícone preservado byte a byte (SHA-256 `dea8f364…aa0d3`). Na variante mínima, `diff` do `plugin.json` contra o original: só a linha `version` trocada e a linha `mcpServers` acrescentada. O validador recusa `type` `"streamable-http"`/`"sse"` no formato Codex e qualquer campo alterado fora da lista permitida da variante.

## 4. Inspeção somente leitura em produção (Supabase)

| Consulta | Resultado |
|---|---|
| Privilégios do papel `monitoria_mcp_readonly` | SELECT em 27 tabelas; INSERT só em `mcp_tool_audit_logs` |
| Concessões MCP | 11 clientes OAuth ativos; 0 revogadas |
| Kit LGPD preenchido | 1 de 63 organizações |
| Padrões da equipe ativos | 2 |

Nenhum dado pessoal foi lido; nenhuma escrita.

## 5. Isolamento entre as plataformas

- Os dois pacotes apontam para o mesmo endpoint e o mesmo servidor de autorização; nenhum altera ferramentas, permissões, OAuth, retenção, vídeo ou câmeras.
- A listagem Claude e o manifesto OpenAI descrevem as mesmas 17 ferramentas somente leitura e os mesmos limites.
- Conflito potencial: a restrição B1 (perfil agregado) recomendada para o Claude afetaria também novas conexões OpenAI. Por isso ela é proposta por concessão, explícita e verificável, com concessões existentes inalteradas — nunca por detecção de plataforma.

## 6. GitHub Actions — run 49858863631 (PR #332)

Workflow “Validate Web App” (`.github/workflows/validate-web.yml`), job “check + test + build”, falhou na etapa **Tests** com a HEAD do PR `8df5f96`. Comparação com a `main` no mesmo SHA base `827666a4` (run 49835751300, push):

| Run | SHA | Testes | Aprovados | Falhas |
|---|---|---|---|---|
| 49835751300 (`main`) | `827666a4` | 2.131 | 2.097 | 27 |
| 49858863631 (PR #332) | `8df5f96` | 2.140 | 2.105 | 28 |

- Os 9 testes a mais do PR são os de `test/mcp-directory-submissions.test.ts`; todos passaram, assim como as demais suítes MCP.
- As **27 falhas da `main` são idênticas nas duas execuções** e já existiam antes deste PR (execuções anteriores da `main` também falham na etapa Tests). Arquivos: `pdv-visual-queue-postgres` (3), `first-access-guidance` (2), `vip-gate6`, `storage-streaming`, `phase12-launch-gate-intelligent-alerts`, `pdv-visual-storage`, `pdv-visual-calibration`, `pdv-unified-visual-estimate`, `pdv-temporal-storage-postgres`, `pdv-temporal-reconciliation-postgres`, `pdv-sale-expanded-and-navigation`, `pdv-sale-evidence-independence`, `pdv-legal-sync-and-vision`, `pdv-difference-pagination-ties`, `pdv-current-stack-roundtrip`, `meeting-child-search-ux`, `landing-differentials`, `cloud-assisted-integration`, `avisos-phone-otp-consent`, `avisos-one-click-customer-flow`, `avisos-customer-ux`, `agent-0104-http-routes-pglite`, `agent-0104-api-auth-coverage`, `admin-video-lab`.
- A 28ª falha, “RTSP público com ou sem autenticação; cifra ligada a job/request” (`test/cloud-rtsp-source-seal.test.ts:18`, *Missing expected exception*), passou na `main` e é **intermitente**: localmente, sem nenhuma alteração, falhou em 3 de 10 execuções. Causa provável: o teste adultera o último caractere base64url do selo, e às vezes a troca atinge apenas bits de preenchimento, de modo que o selo continua válido.
- O PR altera somente `submissions/` e um teste novo; não toca nenhum arquivo dessas suítes.

**Conclusão:** as falhas são preexistentes ou intermitentes e não têm relação com este PR. Por instrução do responsável, não foram corrigidas aqui (Agent, PDV, Avisos e demais funcionalidades ficam fora do escopo). Recomenda-se tratá-las em tarefa própria; enquanto isso, o check “Validate Web App” não serve como sinal de regressão para PRs.

## 7. Pendências que dependem de acesso externo

- Contas de teste para isolamento ponta a ponta com duas organizações, expiração de token e revogação real.
- Testes no ChatGPT e no Claude como conectores, nas superfícies exigidas.
- Portais OpenAI e Anthropic (sem acesso nesta sessão).
