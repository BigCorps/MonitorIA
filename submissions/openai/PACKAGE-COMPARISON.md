# Pacote OpenAI — original 1.0.2 × atualizado 1.0.3

## Original aprovado (1.0.2) — conferido

| Item | Valor |
|---|---|
| Plugin ID | `plugin_asdk_app_6a7212127dd881919903838689b8156b` |
| Arquivo | `original/app-6a7212127dd881919903838689b8156b-1.0.2.zip` (cópia somente leitura, 1.847 bytes) |
| SHA-256 do ZIP | `b38bcd68219ff35069bfce74e4b7c5b6738b398d020a13fb2a13cae6f9403d14` |
| Conteúdo | `.codex-plugin/plugin.json` (1.688 bytes) e `assets/monitoria-icon.svg` (1.793 bytes, SHA-256 `dea8f364…aa0d3`) |
| MCP | **sem `.mcp.json` e sem `mcpServers`** — confirmado |
| `extensions.com.openai.id` | ausente (nada a preservar) |
| `name` | `app-6a7212127dd881919903838689b8156b` |
| `author.name` / `developerName` | `Bigcorps Tecnologia LTA` (coerente com a razão social da Receita, “BIGCORPS TECNOLOGIA LTA”) |
| `shortDescription` | “Memória visual de câmeras” |
| `category` | Business & Operations |
| `capabilities` | `[]` |
| `defaultPrompt` | “Resumir o que aconteceu”, “Verificar minhas câmeras”, “Encontrar um acontecimento” |
| URLs | site, suporte, privacidade e termos oficiais |

Os valores aprovados foram mantidos. O ícone vem do original, sem alterar nenhum byte.

## Formato escolhido: compatibilidade Codex

| Critério | Codex (`.codex-plugin/plugin.json` + `.mcp.json`) | Portátil (`plugin.json` + `mcp.json`) |
|---|---|---|
| Formato do pacote aprovado | **Mesmo** | Diferente |
| Aceito para atualização | Sim (documentação vigente) | Sim, recomendado para pacotes **novos** |
| Identidade | `name` + `interface` no mesmo lugar do aprovado | `extensions.com.openai.interface`; se presente, ignora `.codex-plugin` |
| MCP | `mcpServers: "./.mcp.json"`, entrada sem `type` | `mcp.json` com `$schema` e `type: "streamable-http"` obrigatórios |
| Risco | Menor: só acrescenta a declaração que faltava | Mudar o formato num registro migrado acrescenta uma variável a um fluxo já instável |

Os formatos não foram misturados: não há `plugin.json` na raiz nem `$schema`.

## Mudanças em relação ao 1.0.2 (diferença completa gerada por `--original`)

| Campo | 1.0.2 | 1.0.3 | Motivo |
|---|---|---|---|
| `version` | 1.0.2 | 1.0.3 | Atualização exige versão nova |
| `mcpServers` | ausente | `./.mcp.json` | Erro “This package omits the plugin's existing MCP” |
| `.mcp.json` | ausente | 1 servidor `monitoria` → `https://monitoria.cam/mcp` | Mesma origem aprovada |
| `interface.longDescription` | texto aprovado | texto aprovado **+ um parágrafo** (somente leitura, sem identidade/reconhecimento facial, aviso às pessoas, revisão humana) | Transparência; mesma linha da correção Claude |
| `extensions.com.openai.publication.release_notes` | ausente | presente | Recomendado |

Nenhum outro campo mudou. Não há `review.*` no ZIP: os casos e a conta de demonstração já aprovados continuam no portal; `--with-review --demo-url` embute `review/test-cases.json` só se o portal pedir.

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
