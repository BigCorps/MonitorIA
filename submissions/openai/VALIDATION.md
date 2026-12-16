# Validação do pacote OpenAI

| Verificação | Como | Resultado |
|---|---|---|
| Manifesto JSON e campos obrigatórios (formato Codex) | `build_openai_package.py` + teste | OK |
| Limites (displayName/shortDescription ≤ 30, longDescription ≤ 4000, developerName ≤ 80, defaultPrompt ≤ 3×128, keywords ≤ 25) | script + teste | OK |
| Estrutura ZIP: só `.codex-plugin/plugin.json`, `.mcp.json`, `assets/monitoria-icon.svg` | script + `unzip -l` | OK |
| Caminhos relativos `./` existentes | script | OK |
| Ícone SVG quadrado, sem script/referência externa, < 5 MiB | script | OK — ícone do 1.0.2 copiado sem alterar nenhum byte |
| Identidade: `name`, desenvolvedor, categoria, prompts e URLs iguais ao 1.0.2; versão 1.0.3; original sem `id` | `--original` + teste | OK |
| MCP: exatamente um servidor, HTTPS, URL aprovada, sem `headers`/`command` | script + teste | OK |
| OAuth: `oauth`, DCR, endpoints idênticos ao metadata real | script + probe ao vivo | OK |
| Sem segredos, JWT, `service_role`, RTSP, URLs assinadas | script + teste | OK |
| Sem `.app.json`, `apps`, hooks, skills, `test_credentials` | script + teste | OK |
| Casos de revisão: 5 positivos + 3 negativos com ferramentas existentes | teste | OK |
| URLs de site/privacidade/termos/suporte respondem 200 | probe | OK, **mas suporte tem texto provisório (F1)** |
| Reprodutibilidade | dois builds → mesmo SHA | OK |


Artefato: `artifacts/monitoria-openai-plugin-1.0.3.zip` · SHA-256 `56c2164701b4bbc5ae64267f6dd5aafaf7db52657f5905d50f37616f0e043374` · construído com `--original` (`INVENTORY.json: provisional=false`). Original: `original/` (SHA-256 `b38bcd68…03d14`).

Saída completa do probe e dos testes: `../shared/CROSS-PLATFORM-VALIDATION.md`.
