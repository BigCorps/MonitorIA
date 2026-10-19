---
name: grill-with-docs
description: "Conduzir revisão de decisões de uma mudança média/crítica e registrar apenas terminologia e ADRs realmente duráveis, respeitando as fontes canônicas do MonitorIA."
disable-model-invocation: true
---

# Grill-with-docs — adaptação BigCorps

**Finalidade:** aplicar a disciplina de `grill-me` e preservar o motivo das decisões importantes para futuros agentes/Codex.

1. Leia `AGENTS.md`, `README-CONTINUIDADE.md`, `docs/PRODUCT-CONTRACT.md`, `docs/agents/BIGCORPS-PLANNING.md` e o código/testes atuais antes de interrogar o responsável. Mantenha a hierarquia de verdade estabelecida em `AGENTS.md`.
2. Execute a análise de `.agents/skills/grill-me/SKILL.md`: identifique premissas, dependências, alternativas, cenários de falha e decisão pendente; não refaça perguntas sobre escolhas já explícitas.
3. **Glossário:** compare nomes discutidos com o código e contratos. Quando um termo do domínio estiver definido e for útil para outros agentes, acrescente-o a `GLOSSARY.md` na raiz (criá-lo apenas no primeiro termo confirmado). Registre **significado de negócio**, não endpoints, versões, tabelas, segredos, preços voláteis ou planejamento. Não invente definição ou substitua contratos.
4. **ADRs:** crie `docs/adr/NNNN-titulo.md` somente se a escolha for (a) onerosa para reverter, (b) surpreendente sem contexto, e (c) fruto de trade-off real entre alternativas. Escolha o próximo número livre. Registre contexto, alternativas, decisão, consequências, riscos, evidências e data. Marque `proposta` enquanto não houver decisão confirmada; não apresente proposta como decisão aprovada.
5. Antes de documentar, pesquise documentação existente para evitar duplicar `AGENTS.md`, `README-CONTINUIDADE.md`, `docs/PRODUCT-CONTRACT.md` ou as especificações/migrations existentes. Referencie o arquivo canônico em vez de copiá-lo.
6. Para alterações de comportamento, proponha matriz de regressão Standard/VIP, autorizações/RLS, Avisos, Pesquisa IA, integrações e Agent conforme as superfícies **realmente tocadas**, incluindo fluxo sem integração. Segurança e dados sensíveis exigem revisão independente.
7. Entregue síntese com arquivos novos/alterados, fatos verificados, decisões aprovadas, ADRs propostas, testes/gates e pendências. **Não** confunda documentação de planejamento com autorização de execução.

**Prioridades:** nenhuma skill altera `main`, `staging`, Supabase, Vercel, pagamentos, notificações reais ou distribuições do Agent sem autorização explícita, conforme o `AGENTS.md`.

**Referência de abordagem:** inspirado em `grill-with-docs` e `domain-modeling` de Matt Pocock (MIT), adaptado em texto independente para a BigCorps.
