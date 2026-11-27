# Relatórios diários — fundação de agregação (incompleta, não publicar)
Esta alteração não habilita relatórios, não envia push e não altera produção. O módulo puro recebe linhas previamente autorizadas, classificadas pelas regras existentes e deduplicadas por identidade fiscal.
- Reusar `loadPdvMonitoringSales` e `isPdvDifferenceCandidate` (monitoring-sales.ts), incluindo gates, floors e terminal/câmera/zona autorizados. Não substituir o filtro de inconsistência por SQL aproximado.
- Análise: resolver o estado no nível da venda, com partes esperadas, pendentes, falhas e retenção; não confundir clipes analisados com cobertura oficial.
- Períodos: usar fonte canônica efetiva e nunca inferir cobertura de uma sessão aberta ou ausência de acontecimentos.
- Isolamento: ainda falta implementar a autorização individual Standard/VIP, escopo de sites/câmeras, trial, retenção, persistência e RLS. O módulo não é fronteira de segurança.
- Entrega: reusar cron de Avisos e inscrição OneSignal, com outbox separado, idempotência do provedor e ausência de crédito. Não usar os limites/regras de avisos pagos para o relatório.
- UI: aba Avisos, data absoluta e contexto nos links Acontecimentos/Pesquisa IA. Sem chamadas automáticas à IA.
- Auditoria inicial somente leitura, 25/11/2026 America/Sao_Paulo: 59 registros fiscais Dreams Foods, 59 com pagamento e não estornados, 2 com cancelamento de item, 45 com todos os clipes existentes analisados, 9 com clipe inconclusivo, 0 sem clipe, 1 código de filial. Não é validação do dashboard, não representa necessariamente todas as filiais e não comprova cobertura elegível.
- Pendente: integração completa, migration, validação de RLS/retention, teste real do push e release main. Não fazer merge desta fundação como se fosse entrega concluída.
