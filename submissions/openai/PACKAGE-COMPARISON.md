# Pacote OpenAI — original 1.0.2 × atualizado 1.0.3

## Original aprovado (1.0.2)

| Item | Valor |
|---|---|
| Plugin ID | `plugin_asdk_app_6a7212127dd881919903838689b8156b` |
| Nome técnico | `app-6a7212127dd881919903838689b8156b` |
| Desenvolvedor | BigCorps Tecnologia · categoria Business & Operations |
| Arquivo | `app-6a7212127dd881919903838689b8156b-1.0.2(1).zip` |
| Conteúdo relatado | `.codex-plugin/plugin.json`, `assets/monitoria-icon.svg`; **sem `.mcp.json` e sem `mcpServers`** |

**O anexo não estava disponível nesta sessão.** SHA-256, conteúdo exato e bytes do ícone **não foram conferidos**. O ZIP gerado é provisório até rodar:

```bash
python3 -I submissions/scripts/build_openai_package.py --original "/caminho/app-6a7212127dd881919903838689b8156b-1.0.2(1).zip"
```

O script lê o original sem alterá-lo, calcula o SHA-256, recusa se o `name` diferir, preserva `extensions.com.openai.id` se existir, copia o ícone byte a byte e grava a comparação campo a campo em `artifacts/INVENTORY.json`. Guarde o original fora do repositório (contém metadados do portal) ou commite-o em `openai/original/` somente se o responsável aprovar.

## Formato escolhido: compatibilidade Codex

| Critério | Codex (`.codex-plugin/plugin.json` + `.mcp.json`) | Portátil (`plugin.json` + `mcp.json`) |
|---|---|---|
| Formato do pacote aprovado | **Mesmo** | Diferente |
| Aceito para atualização | Sim (documentação vigente) | Sim, recomendado para pacotes **novos** |
| Identidade | `name` + `interface` no mesmo lugar do aprovado | `extensions.com.openai.interface`; se presente, ignora `.codex-plugin` |
| MCP | `mcpServers: "./.mcp.json"`, entrada sem `type` | `mcp.json` com `$schema` e `type: "streamable-http"` obrigatórios |
| Risco | Menor: só acrescenta a declaração que faltava | Mudar o formato num registro migrado acrescenta uma variável a um fluxo já instável |

Os formatos não foram misturados: não há `plugin.json` na raiz nem `$schema`.

## Mudanças em relação ao relatado no 1.0.2

| Campo | 1.0.2 | 1.0.3 | Motivo |
|---|---|---|---|
| `version` | 1.0.2 | 1.0.3 | Atualização exige versão nova |
| `mcpServers` | ausente | `./.mcp.json` | Erro “This package omits the plugin's existing MCP” |
| `.mcp.json` | ausente | 1 servidor `monitoria` → `https://monitoria.cam/mcp` | Mesma origem aprovada (troca de origem exige novo plugin) |
| `auth` | — | `oauth` + DCR (ver abaixo) | Contrato real do servidor |
| `interface.*` URLs | a conferir | site, suporte, privacidade, termos | Obrigatórios na revisão MCP |
| `interface.longDescription` | a conferir | inclui slogan, somente leitura, limites e responsabilidade de aviso às pessoas | Transparência (mesma linha da correção Claude) |
| `publication.release_notes` | — | presente | Recomendado |
| `review.*` | — | **não incluído por padrão** | Os casos aprovados permanecem no portal; `--with-review --demo-url` embute os 5+3 casos de `review/test-cases.json` se o portal exigir |
| `extensions.com.openai.id` | a conferir | copiado do original se existir | Preservar ID atribuído |

Sem `.app.json`, `apps`, hooks, skills, `headers`, chaves ou segredos.

## Autenticação: `oauth`, não `mixed`

- Definição vigente: `mixed` = servidor com acesso **anônimo e** OAuth; `oauth` = servidor exige OAuth.
- No servidor atual, só os métodos de protocolo (`initialize`, `tools/list`, `ping`) são anônimos. As 17 ferramentas declaram `securitySchemes: [{type:"oauth2"}]`, nenhuma `noauth`, e qualquer `tools/call` sem token recebe 401.
- Logo `oauth` descreve o contrato. `mixed` foi usado em tentativas anteriores e não deve ser repetido por inércia. `none` nunca.
- **Risco residual:** se o registro migrado guardou `mixed` internamente, o portal pode tratar a mudança como “substituição” da conexão. Não há como verificar pelo pacote; se o erro mudar para incompatibilidade de autenticação, registrar no chamado antes de qualquer alteração.

| Campo | Valor | Fonte |
|---|---|---|
| `authorizationUrl` | `https://xwejfayeackbrilipgrj.supabase.co/auth/v1/oauth/authorize` | metadata do AS (ao vivo) |
| `tokenUrl` | `…/auth/v1/oauth/token` | idem |
| `registrationUrl` | `…/auth/v1/oauth/clients/register` | idem |
| `resource` | `https://monitoria.cam/mcp` | PRM e audience exigida em `src/mcp/auth.ts` |
| `client.mode` | `dcr` | `registration_endpoint` publicado; **CIMD não anunciado**; `provided` exigiria client gerenciado no dashboard |
| escopos | não fixados | ChatGPT pede os escopos OIDC anunciados (`openid email profile`); todos habilitados no Supabase |
| PKCE | S256 anunciado | ok |

## Chave do servidor

Sem `.mcp.json` no original, não há chave anterior a preservar. Usada `monitoria`. Relatos públicos indicam que a chave pode importar em registros migrados; se o portal informar uma chave/`id` esperado (`asdk_app_…`), ajustar `.mcp.json` e reconstruir — o script valida o formato `asdk_app_`/`connector_`.
