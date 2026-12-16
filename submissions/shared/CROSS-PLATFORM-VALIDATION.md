# Validação compartilhada OpenAI + Claude

Data: 16/12/2026 · Base `827666a4` · Mesmo servidor `https://monitoria.cam/mcp` para as duas plataformas.

## 1. Testes do repositório

```bash
node --import tsx --test test/mcp-*.test.ts test/assistant-mcp-guidance.test.ts
```

Resultado: **37/37 aprovados** (29 existentes + 8 novos em `test/mcp-directory-submissions.test.ts`). `npx tsc --noEmit`: sem erros.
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
[BLOCK] suporte sem texto provisório                 texto provisório presente
[BLOCK] suporte com contato verificável              
[warn ] privacidade cita Claude/Anthropic            
[warn ] página MCP cita Claude                       
[warn ] página MCP com aviso às pessoas monitoradas  

2 achado(s) bloqueante(s).
```

## 3. Build do pacote OpenAI

```bash
python3 -I submissions/scripts/build_openai_package.py            # provisório (sem o ZIP 1.0.2)
python3 -I submissions/scripts/build_openai_package.py --original "<zip 1.0.2>"
```

Saída atual: `OK monitoria-openai-plugin-1.0.3.zip sha256=b61bca7c5f7e0cf76766a3363a33027e09c02474f6ab9e9c078bbf9cfd3f4059`, com o aviso de que o original não foi comparado. Testado também com um ZIP 1.0.2 **sintético** (fora do repositório): preserva `id` e ícone byte a byte e gera a comparação campo a campo; `--with-review` sem `--demo-url` é recusado.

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

## 6. Pendências que dependem de acesso externo

- ZIP 1.0.2 original (anexo não recebido nesta sessão).
- Contas de teste para isolamento ponta a ponta com duas organizações, expiração de token e revogação real.
- Testes no ChatGPT e no Claude como conectores, nas superfícies exigidas.
- Portais OpenAI e Anthropic (sem acesso nesta sessão).
