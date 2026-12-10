# Mini Marketing — integração webhook v1 (fase de homologação)

## Escopo e evidência
Sandbox v1 recebeu oito eventos de duas vendas fictícias: abertura, recusa, retirada parcial, pagamento, cancelamento, estorno e abandono. Ordem de chegada incluiu revisão histórica. O terminal de produção autorizado não enviou amostra real até esta inspeção. Nenhum evento sandbox deve virar venda operacional.

| Capacidade | Evidência |
|---|---|
| Identidade loja/terminal/venda, revisão, horário com fuso | contrato + sandbox |
| Pagamento e cancelamento parcial/total, estorno | sandbox; semântica real pendente |
| Itens (nome, unidade, quantidades, valor) | contrato + sandbox; validar unidades reais |
| Venda real, latência, replay, histórico | pendente |
| Vídeo, zona, duas contagens | pendente |

## Caminho compartilhado
Webhook autenticado -> ledger de eventos por integração, loja e terminal -> normalização do fornecedor (adaptador puro deste PR) -> projeção fiscal autorizada -> agent_pdv_receipts / agent_pdv_terminals -> planner local-receipt-clip-plan -> fila comum pdv_sale_clips -> upload/miniatura -> análises compartilhadas -> PdvMonitoringSale / dashboard padrão.

O adaptador não concede autorização, não grava nem ativa módulo. Preserva ID original e revisão da fonte; usa hash estável de loja/terminal/venda no escopo de módulo. Não inventa pagamento ou quantidade. Quantidade líquida e cancelada permanecem separadas; valores em centavos são convertidos exatamente. A projeção legada suporta três decimais; maior precisão ou divergência fica retida, não arredondada. Itens e pagamentos permanecem como detalhes do adaptador; exposição na UI ainda não implementada. A cancelada sem confirmação de pagamento não vira venda. Confirmar semântica de cancelamento/refund com amostras reais.

## Bloqueios de reutilização (não ignorar)
- agent_pdv_ingest exige revisão consecutiva e primeira revisão 1. Webhook pode iniciar projeção fiscal na revisão 4. Criar projeção autorizada e idempotente de revisões do ledger sem reutilizar credencial local de Syndata; preservar replays/gaps/última revisão. Não criar venda a partir de abertura/desistência.
- loadLocalPdvCaptureGrants: piloto global, provider syndata e IDs numéricos; generalizar por capacidade e autorização explícita, sem habilitar todos os módulos.
- localMonitoringSale / loadModuleSalesPage: restrição syndata e paginação; generalizar com testes de cursor, identidade e autorização.
- revisar RPCs de consulta, grant, ingestão, análise/segunda contagem e continuidade de perfil; algumas verificam provider syndata. Não remover gate sem alternativa de segurança.
- teste de 24h ainda não iniciado. Câmera e perfil ativos não provam gravação contínua. Verificar janela de captura, autorização intensive e ring, prova de venda real/clip/miniatura/duas análises antes de declarar homologação.

## Gates
Obter evento real autorizado e conciliado, com horário e itens. Testes de isolamento/duplicidade/revisão, replay e troca de perfil. Validar regressão PDV Legal e Syndata e câmeras convencionais, escopo misto, filtros, falhas e expiração. Usar fixtures apenas isoladas; nenhuma venda falsa de produção. Não tocar Agent padrão, outros clientes ou credenciais. Ativação do módulo e teste somente após gates aplicáveis.

## Fase 2 — candidato operacional (ainda não implantado)

- Rota `/api/v1/pdv/mini-marketing/webhook` desabilitada por padrão (flag própria; credencial `mwh_live_` distinta da `mwh_test_`).
- `infra/pdv-webhook/operational-schema-candidate.sql` contém a proposta de schema/RPC. Não é uma migration aplicada. Validar em PostgreSQL isolado e gerar migration pela ferramenta canônica antes de produção.
- O ledger e a projeção fiscal compartilham a transação. Credencial escopada ao módulo e terminal, conferência de estabelecimento/Agent/câmera/zona versionada, lock, limite de 60/min, duplicidade por evento e revisão, retenção de eventos históricos sem sobrescrever recibo recente. Projeção desabilitada por padrão e condicionada ao módulo ativado e janela fiscal. Sem importação automática de sandbox.
- Preservar dados e a janela de evidência; nenhum replay de evento de teste pode entrar no dashboard. Revisão posterior não pode alterar horário original de uma venda existente. Detalhes de itens armazenados no recibo quando projetado; exibição no dashboard continua pendente.
- Adicionado teste de contrato que passa o recibo normalizado ao projetor e planner comuns. A autorização da fila real, contrato temporal (v2 ainda exige fornecedor e IDs numéricos), rotas de clipe, recuperação, segunda contagem e SQL de paginação permanecem bloqueios. Não alterar o Agent nem ativar esses caminhos sem validar compatibilidade do runtime e regressões.
- A recepção de amostra real do terminal autorizado pode ocorrer pelo sandbox existente, sem iniciar o teste comercial. Não usar credenciais operacionais até a homologação.
