# Validação do pacote OpenAI

| Verificação | Como | Resultado |
|---|---|---|
| Manifesto JSON e campos obrigatórios (formato Codex) | `build_openai_package.py` + teste | OK |
| Limites (displayName/shortDescription ≤ 30, longDescription ≤ 4000, developerName ≤ 80, defaultPrompt ≤ 3×128, keywords ≤ 25) | script + teste | OK |
| Estrutura ZIP: só `.codex-plugin/plugin.json`, `.mcp.json`, `assets/monitoria-icon.svg` | script + `unzip -l` | OK |
| Caminhos relativos `./` existentes | script | OK |
| Ícone SVG quadrado, sem script/referência externa, < 5 MiB | script | OK — ícone do 1.0.2 copiado sem alterar nenhum byte |
| Identidade: `name`, desenvolvedor, categoria, prompts e URLs iguais ao 1.0.2; versão 1.0.3; original sem `id` | script (lista permitida por variante) + teste | OK |
| `.mcp.json` Codex: `type` `"http"` ou ausente; `"streamable-http"`/`"sse"` recusados | script + teste | OK |
| Variante mínima altera só `version` e `mcpServers`; transparência acrescenta só `longDescription` e `release_notes` | script + `INVENTORY.json` + teste | OK |
| MCP: exatamente um servidor, HTTPS, URL aprovada, sem `headers`/`command` | script + teste | OK |
| OAuth: `oauth`, DCR, endpoints idênticos ao metadata real | script + probe ao vivo | OK |
| Sem segredos, JWT, `service_role`, RTSP, URLs assinadas | script + teste | OK |
| Sem `.app.json`, `apps`, hooks, skills, `test_credentials` | script + teste | OK |
| Casos de revisão: 5 positivos + 3 negativos com ferramentas existentes | teste | OK |
| URLs de site/privacidade/termos/suporte respondem 200 | probe | OK — F1 publicado; probe sem `[BLOCK]` em 16/12/2026 (`ade25e4`) |
| Reprodutibilidade | dois builds → mesmo SHA | OK |


Artefatos (`artifacts/SHA256SUMS`, `INVENTORY.json`), construídos a partir de `original/` (SHA-256 `b38bcd68…03d14`):

| ZIP | SHA-256 | Bytes |
|---|---|---|
| `monitoria-openai-plugin-1.0.3-minimal-http.zip` (recomendado) | `3972c6e7add9edfc29c6cc2ace2c599261727c31ab7e86242d28e8a7015388b1` | 2.179 |
| `monitoria-openai-plugin-1.0.3-transparency-http.zip` | `fe3a7af22d3cd6c11f3084e2b50ac7b4efc4ba08b51f99db719c5858103e32bc` | 2.732 |
| `monitoria-openai-plugin-1.0.3-minimal-notype.zip` (reserva) | `6b3510afef42d84097632aa177ee67d79a903ffc4c1d48434fc290731639d8e1` | 2.177 |

O ZIP anterior `monitoria-openai-plugin-1.0.3.zip` (`56c21647…`, sem `type`, com `longDescription` alterada) foi substituído e não deve ser enviado.

Saída completa do probe e dos testes: `../shared/CROSS-PLATFORM-VALIDATION.md`.
