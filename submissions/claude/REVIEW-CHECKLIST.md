# Checklist de reenvio — Claude Connectors Directory

Submissão existente: claude.ai/directory/manage → MonitorIA (BigCorps) → **Alterações solicitadas**. Não excluir. Não reenviar nem recorrer sem autorização do responsável.

## Bloqueios atuais (16/12/2026)

- [ ] **F1** Página de suporte sem texto provisório e com contato verificável (bloqueante para qualquer reenvio).
- [ ] **Decisão do responsável** sobre o escopo individual de pessoas: Opção A (B1, recomendada) ou Opção B (pedido de esclarecimento). Ver `POLICY-COMPLIANCE.md` §6.
- [ ] **F2** Página MCP com seção visível sobre pessoas monitoradas e menção a Claude.
- [ ] **F3** Política de privacidade MCP citando Claude/Anthropic e as categorias reais (descritores de aparência, padrões da equipe, classificação ampla de idade).
- [ ] Organização de demonstração com dados fictícios e usuário sem MFA (para revisão Verified, enviado só por e-mail quando pedido).

## Antes de reenviar

- [ ] `node --import tsx --test test/mcp-*.test.ts test/mcp-directory-submissions.test.ts` verde.
- [ ] `python3 -I submissions/scripts/probe_mcp_public.py` sem `[BLOCK]`.
- [ ] Conector testado no Claude (custom connector) e no MCP Inspector: todos os casos de `TEST-CASES.md`, com saída real registrada.
- [ ] Se B1 aprovado: implementado, testado (perfil agregado sem dados individuais; perfil detalhado só com atestação; concessões antigas inalteradas), publicado e verificado em produção.
- [ ] Portal → **Listing**: colar os blocos de `LISTING.md` (nome, one-liner, descrição, URLs). Usar o parágrafo **[AFTER B1]** somente com B1 em produção.
- [ ] Portal → **Use cases**: exemplos 1–5; pré-requisito “MonitorIA.cam account with connected cameras”; **reads data** apenas.
- [ ] Portal → **Authentication**: obrigatória, OAuth com DCR; não inserir client secret.
- [ ] Portal → **Data handling**: API própria; sem dados de saúde; sem conteúdo patrocinado.
- [ ] Portal → **Test & launch**: confirmar somente após executar todos os casos.
- [ ] Portal → **Compliance**: ler e aceitar as 7 declarações (diretrizes, API própria, sem transações financeiras, sem geração de mídia, sem prompt injection, sem coleta de conversa, documentação pública).
- [ ] Resposta ao revisor: `REVIEW-RESPONSE.md` §A (com B1) ou §B (sem B1). Escalonamento: `mcp-review@anthropic.com`.
- [ ] Não afirmar consentimento, sinalização universal ou conformidade de todos os clientes.

## Depois do reenvio

- [ ] Acompanhar status e feedback no portal.
- [ ] Registrar data, versão do texto e resposta da Anthropic neste diretório.
- [ ] Qualquer mudança material futura em ferramentas, dados ou endpoint deve ser comunicada (Directory Policy §3).
