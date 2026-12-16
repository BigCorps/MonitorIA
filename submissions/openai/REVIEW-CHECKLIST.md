# Checklist OpenAI — recuperar a publicação sem perder o plugin 1.0.2

## Problema resolvível no pacote (feito nesta branch)

- [x] Declaração MCP restaurada (`mcpServers` + `.mcp.json`, mesma URL aprovada).
- [x] `auth` completo e coerente com o servidor (`oauth`, DCR, URLs reais do Supabase, `resource`).
- [x] Identidade: mesmo `name`; ícone e `id` preservados automaticamente a partir de `original/`.
- [x] `.mcp.json` com `"type": "http"` (resposta do suporte automatizado, ver `PACKAGE-COMPARISON.md`) e variante de reserva sem `type`. Candidata inicial: mínima + http (decisão do responsável, 16/12/2026).
- [ ] Equipe humana do chamado confirmar `type` e permanência do bloco `auth` (o exemplo automatizado não o traz).
- [x] Sem `.app.json`, hooks, skills, `headers`, segredos ou URLs assinadas.
- [x] ZIP determinístico + SHA-256 + inventário.
- [x] Três variantes a partir do ZIP 1.0.2 original (`PACKAGE-COMPARISON.md`): **mínima + http** (só `version` e `mcpServers`), transparência + http, mínima sem `type`.

## Problema da plataforma (não resolvível pelo pacote)

- [ ] OpenAI restaurar/permitir configurar a associação do MCP migrado (`SUPPORT-CASE-17823458.md`).
- Seguir a orientação pública do suporte: **não** reconectar, reconfigurar o MCP, excluir, relistar nem reenviar ZIPs repetidamente enquanto o chamado estiver aberto.

## Pré-requisitos externos antes do upload

- [x] **F1**: página de suporte com canais oficiais (e-mail, WhatsApp, privacidade, segurança) e revogação — publicada pela PR #333 (`ade25e4`), conferida em produção em 16/12/2026.
- [x] **F3**: política MCP declara as categorias realmente retornadas (descritores visuais não biométricos, papéis operacionais prováveis, padrões habituais da equipe, faixa etária probabilística) e os destinatários OpenAI e Anthropic — publicada (`ade25e4`), conferida em produção.
- [ ] ~~B2~~ Não será feito nesta etapa: o responsável decidiu não alterar o backend (16/12/2026). As categorias retornadas estão declaradas na política (F3).
- [x] Domínio: `/.well-known/openai-apps-challenge` responde 200 (verificado de novo em 16/12/2026, após o deploy de `ade25e4`).
- [x] Conta de revisão com dados fictícios já cadastrada no portal na submissão inicial (credenciais só no dashboard, nunca no ZIP). Confirmar antes do upload que ela continua sem MFA e com senha válida.
- [ ] Vídeo de demonstração acessível, se o portal exigir nova revisão completa (`--with-review --demo-url`).

## Sequência quando a OpenAI liberar

1. Confirmar com o suporte a chave do servidor, o `auth.type` e o `type` (`"http"`) esperados; ajustar `.mcp.json` se necessário e reconstruir.
2. `python3 -I submissions/scripts/build_openai_package.py --check-only` → sem erros e mesmos SHA-256 de `artifacts/SHA256SUMS`.
3. `python3 -I submissions/scripts/probe_mcp_public.py` → sem `[BLOCK]`.
4. No dashboard: abrir o plugin existente → **Upload plugin to make changes** → enviar `artifacts/monitoria-openai-plugin-1.0.3-minimal-http.zip`. Se o portal recusar `type`, usar `…-minimal-notype.zip`. A variante de transparência vai numa atualização seguinte (versão 1.0.4). Não criar plugin novo.
5. Conferir no rascunho: MCP “Configured”, mesma URL, 17 ferramentas, annotations, domínio verificado.
6. Executar os 5 casos positivos e 3 negativos (`review/test-cases.json`) em conversas novas, nas superfícies exigidas; registrar ferramenta acionada e saída real.
7. Submeter para revisão somente com autorização. Publicar só depois da aprovação; publicar uma atualização aprovada substitui a versão anterior.
8. Atualizar `docs/integrations/OPENAI-MCP-REVIEW.md` com o resultado.

## Não fazer

- Não alterar a origem `https://monitoria.cam` (nova origem = novo plugin).
- Não trocar o `name` nem criar outra identidade.
- Não usar `auth.type: "none"` ou `mixed` sem ferramentas anônimas reais.
- Não incluir `test_credentials`/`reviewer_instructions` no ZIP.
