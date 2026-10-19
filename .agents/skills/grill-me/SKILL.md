---
name: grill-me
description: "Revisar uma ideia ou mudança com perguntas essenciais, hipóteses e riscos antes de implementar; usar quando o usuário pedir grill-me, revisão de requisitos ou stress test de uma proposta."
disable-model-invocation: true
---

# Grill-me — adaptação BigCorps

**Objetivo:** esclarecer decisões reais, não transformar toda tarefa em uma entrevista.

1. Leia primeiro `AGENTS.md`, `README-CONTINUIDADE.md`, `docs/PRODUCT-CONTRACT.md` e o código/testes relevantes na HEAD atual. Consulte `docs/agents/BIGCORPS-PLANNING.md`. As fontes canônicas prevalecem sobre esta skill.
2. Classifique a mudança:
   - **Trivial/reversível:** não abrir sessão de perguntas; executar o fluxo normal se já houver autorização.
   - **Média:** levantar apenas riscos e decisões ainda abertas; propor uma solução preferida.
   - **Crítica/irreversível:** mapear pré-requisitos, alternativas, falhas, isolamento entre Standard/VIP, segurança e rollback antes de propor implementação.
3. Investigue fatos diretamente no GitHub, testes e documentação. Não peça ao responsável informações que já estejam disponíveis em fontes verificáveis. Diferencie fatos confirmados, hipóteses e desconhecidos.
4. Organize decisões como uma árvore de dependências. Perguntas independentes podem ser agrupadas em **uma rodada curta**, cada uma com opção recomendada e justificativa. Não pergunte sobre decisão que depende de outra ainda não resolvida. Evite perguntas repetidas ou sobre decisões já autorizadas.
5. Para cada ponto relevante, proponha cenário de falha concreto, efeito no cliente, teste observável e abordagem de recuperação. Preserve o comportamento de clientes sem a nova integração/funcionalidade.
6. Resuma: escopo autorizado, fora de escopo, riscos, escolhas firmadas, critérios verificáveis, cenários de regressão e dúvidas reais ainda pendentes.
7. Só passe à implementação após confirmação do escopo e autorização exigida pelo `AGENTS.md`. Uma sessão de planejamento **nunca** autoriza push, merge, deploy, alteração de produção, migration, cobrança ou acionamento do Agent.

**Saída esperada:** plano curto e acionável, proporcional ao risco. Para registrar linguagem ou decisões duráveis, usar `grill-with-docs` em vez de produzir documentação duplicada.

**Referência de abordagem:** inspirado em `grill-me` de Matt Pocock (MIT), com procedimento reescrito para o MonitorIA.
