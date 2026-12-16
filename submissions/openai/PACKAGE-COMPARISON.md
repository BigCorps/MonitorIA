# Pacote OpenAI — original 1.0.2 × variantes 1.0.3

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
| MCP | `mcpServers: "./.mcp.json"`; `type` da entrada: `"http"` (orientação do suporte) ou ausente (exemplo público) | `mcp.json` com `$schema` e `type: "streamable-http"` obrigatórios |
| Risco | Menor: só acrescenta a declaração que faltava | Mudar o formato num registro migrado acrescenta uma variável a um fluxo já instável |

Os formatos não foram misturados: não há `plugin.json` na raiz nem `$schema`.

## `type` do servidor no `.mcp.json` Codex

| Fonte | O que diz |
|---|---|
| Suporte **automatizado** da OpenAI (histórico do chamado, transcrito pelo responsável em 16/12/2026) | “Based on the plugin packaging format, please make your .mcp.json match this exactly (the type field is required in the documented format), then re-zip and retry upload/publish:” — exemplo com a entrada `monitoria` contendo apenas `"type": "http"` e `"url": "https://monitoria.cam/mcp"` |
| Documentação pública de plugins (formato Codex) | o exemplo de `.mcp.json` traz `url` e `extensions.com.openai.auth`, **sem `type`**; nenhum código de erro publicado trata de transporte ausente |
| Documentação pública (formato portátil) | `type: "streamable-http"` obrigatório — **não** se aplica ao `.mcp.json` Codex |
| Pacotes públicos aceitos consultados | formato Codex sem `type`; formato portátil com `"streamable-http"`; nenhum com `"http"` |

Conclusão:

- A resposta veio do suporte **automatizado**, não da equipe humana de revisão, e afirma que `type` é obrigatório “no formato documentado”, o que o exemplo público do formato Codex não confirma. Por isso ela **não prevalece automaticamente** sobre a documentação oficial: as duas formas ficam prontas.
- Decisão do responsável (16/12/2026): **candidata inicial = variante mínima com `"type": "http"`**; reserva = mínima sem `type`; transparência fica para depois.
- `"http"` é o valor que o `.mcp.json` de clientes MCP usa para servidores remotos Streamable HTTP. O validador aceita `"http"` ou ausente e recusa `"streamable-http"`/`"sse"` no formato Codex (valores do formato portátil ou de transporte obsoleto).
- **Divergência registrada:** o exemplo do suporte não traz `extensions.com.openai.auth`. As variantes mantêm o bloco `auth` (`oauth` + DCR), porque o formato documentado declara a autenticação nesse lugar e todas as 17 ferramentas exigem OAuth; interpretamos o “match this exactly” como o formato da entrada (`type` + `url`), não como ordem de retirar a autenticação. Uma variante sem `auth` **não** foi gerada: só deve ser considerada se a equipe humana do chamado pedir, porque o portal poderia tratar o servidor como sem autenticação. A pergunta está no relatório do chamado.

## Variantes geradas (todas a partir do ZIP 1.0.2 do repositório)

| Variante | ZIP | Campos alterados em relação ao 1.0.2 | Uso |
|---|---|---|---|
| **Mínima + `type: http`** | `monitoria-openai-plugin-1.0.3-minimal-http.zip` | `version`, `mcpServers` | **Recomendada para a recuperação** |
| Transparência + `type: http` | `monitoria-openai-plugin-1.0.3-transparency-http.zip` | `version`, `mcpServers`, `interface.longDescription`, `extensions.com.openai.publication.release_notes` | Atualização de listagem, depois da recuperação |
| Mínima sem `type` | `monitoria-openai-plugin-1.0.3-minimal-notype.zip` | `version`, `mcpServers` | Reserva, se o portal recusar `type` |

Nas três: mesmo `name`, autor, `developerName`, `shortDescription`, categoria, `capabilities: []`, prompts, quatro URLs e ícone byte a byte; mesmo `.mcp.json` (chave `monitoria`, `oauth`/DCR) exceto pelo `type`. O script recusa qualquer campo alterado fora da lista permitida de cada variante. Na variante mínima o `plugin.json` é o original com a linha `version` trocada e a linha `mcpServers` acrescentada logo depois, com a mesma serialização (diff de 2 linhas).

### Mínima × transparência

| Critério | Mínima | Transparência |
|---|---|---|
| Resolve “This package omits the plugin's existing MCP” | Sim | Sim |
| Toca metadados aprovados da listagem | Não | Sim (`longDescription`) |
| Superfície para nova revisão de listagem | Só a declaração MCP | Declaração MCP + texto público |
| Variáveis num fluxo de migração já instável | 1 (MCP) | 2 (MCP + texto) |
| Divulga aviso às pessoas e limites probabilísticos no diretório | Não (continuam nas páginas de privacidade/termos) | Sim |

Recomendação: enviar primeiro a **mínima com `type: http`** para recuperar a publicação do 1.0.2 com a menor diferença possível; publicar a transparência como 1.0.4 em seguida (o script aceita só a troca de `version` na fonte), ou antes se a revisão da OpenAI pedir. Nada disso omite capacidade: as 17 ferramentas e os escopos são os mesmos em todas as variantes.

Não há `review.*` nos ZIPs: os casos e a conta de demonstração já aprovados continuam no portal; `--with-review --demo-url` embute `review/test-cases.json` só se o portal pedir (saída em `artifacts/custom/`).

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
