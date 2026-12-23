# Auditoria de visitas em paralelo · etapa 1

A configuração, os diagnósticos e a comparação de métricas são funções internas puras. O padrão é desligado. Não há rota, consumidor, cron, migração, nova captura, autorização de produção nem gravação de resultado neste PR. A ligação com os serviços da Cloud será feita separadamente. Não mudar o perfil da estação, o Agent, o terminal fiscal ou a análise que o lojista já recebe.

## Por que separar a comparação

A ponte de eventos em `src/lib/ordinary-event-bridge.ts` e a migration `20261218222841_ordinary_market_selective_live_fallback.sql` permitem retornar à análise convencional em casos seletivos, inconclusivos ou fora do prazo. O valor `shadow` pode corresponder a uma análise faturável. Por isso a comparação não ocupa uma segunda reserva nem enfileira um evento na ponte. O fluxo comercial atual continua como único responsável por avisos, análise fiscal e mídia publicada.

| Entrada existente | Reuso para a comparação |
|---|---|
| Agent, MediaMTX e arquivo diário V4 | Referências aos originais da câmera autorizada. O CAIXA mantém a janela primária de 72 horas durante o paralelo. |
| Estação local e resultados verificados | Reutilizar evidência compatível com a mesma revisão e finalidade. Manter as contagens fiscais independentes exigidas pelo motor atual. |
| `onii-daily-snapshot.ts` e `onii-daily-archive.ts` | Projetar campos de vendas já normalizadas. Respeitar o dia civil, a unidade e o terminal. |
| `dreams-market-journey-policy.ts` | Reaproveitar as regras de continuidade e cobertura na etapa de associação. O carregador exclusivo da Dreams não é um adaptador genérico. |
| `cloudctl.capacity_status`, arquivo de saúde e inventário V4 | Consumir as medições existentes. Não chamar a operação de recuperação de saúde para obter um diagnóstico. |
| `usage_events`, `event_ingestions`, `clip_generation_requests` e medidores da origem | Usar agregados internos. Separar tráfego observado por rota do total faturado. Ausência de medição não vale zero. |

## Contrato de integração para o próximo PR

1. O servidor autentica e reúne configuração e concessões atuais, identificando a versão do perfil válida na captura. A autorização de visita é separada da autorização fiscal. Nunca projetar a autorização do CAIXA para a câmera de entrada. Consultar novamente em cada uso, inclusive após retomada ou revogação. O resultado de `planVisitComparison` não é uma credencial.
2. Passar a janela semiaberta, a referência opaca do objeto e a revisão das fontes. Enviar ao adaptador somente o snapshot normalizado de origem confiável com o escopo independente da leitura. Cruzamentos de meia-noite exigem todos os dias fechados e revisões válidas. Cabe ao responsável pela conciliação provar a cobertura e resolver hipóteses concorrentes. O relatório do usuário nunca fornece essas permissões.
3. Para `visitDiagnostics`, preparar a mesma leitura temporal das duas câmeras e do host. Separar alerta do volume do Agent da reserva do host. `primaryExpiresByHour` contém 72 somas de bytes que realmente vencem em cada hora seguinte, sem originais fixados. Orçar temporários e evidências protegidas em `extraWorkingBytes`. Usar taxas observadas com margem. O cálculo verifica a hora antes da rotação e trata uma hora adicional como sobreposição. É projeção, sem apagar segmentos ou garantir capacidade.
4. Manter o processamento principal prioritário. Somente depois de validar novamente escopo, cobertura e recursos, aplicar `nextVisitAction`. A indicação `request_shared_qwen` depende de concessão do agendador exclusivo do Qwen. Ocupação gera pendência. Prazo vencido leva a revisão manual. Falha técnica não deve gerar conclusão sobre pagamento.
5. Ao fechar o dia, usar a mesma chave de período e revisão para as duas amostras de `compareVisitDay`. Medir chamadas adicionais à Luna e mídia enviada às Functions exclusivamente pelo paralelo. Qualquer valor positivo bloqueia a comparação de economia. Os custos recebem a mesma base de rateio em centavos, ou nulo se incompletos. Um resultado positivo não libera publicação automática.

O primeiro fechamento parcial informa as lacunas. Comparar inicialmente três dias completos com conferência humana dos alertas e amostra de visitas sem alerta. Não atribuir economia realizada à execução paralela. Manter controle por unidade e reversão por desativação da comparação. Uma troca do fluxo que atende o lojista é uma decisão posterior.

## Verificação local

```sh
node --import tsx --test test/visit-comparison.test.ts test/dreams-market-journey-policy.test.ts test/onii-daily-archive.test.ts test/onii-fiscal-import.test.ts
```
