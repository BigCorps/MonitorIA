# Conciliação temporal automática no sistema atual

Estado em 28/10/2026: implementação preparada, **aguardando homologação real**. Não há comprovação de precisão de produtos nem associação real automática apenas conectando o computador.

## Caminho determinístico

O cron PDV existente executa sincronização de vendas, recuperação de visão temporal e rechecagem de até cinco sessões com resultado visual armazenado. `PDV_TEMPORAL_RECONCILIATION_ENABLED=true` é um gate adicional, desligado por padrão. A rechecagem não chama Ling/Luna e não refaz a visão quando a venda chega atrasada ou muda por cancelamento.

A nova migration `20261028190243_pdv_temporal_reconciliation_off.sql` cria fatos privados de tempo e revisões de conciliação. Nenhum fato, aprovação, agendamento ou gate habilitado é inserido. Não foi aplicada em produção.

Cada revisão é calculada sobre um snapshot mínimo do vídeo analisado, hashes das imagens, geometria atual, provas de tempo, sessões potencialmente concorrentes e vendas/itens do terminal. O banco recalcula seu fingerprint no commit; edição concorrente de venda, zona, prova ou sessão impede confirmar uma revisão antiga. Repetição idêntica não cria outra revisão. Não há estados finais `matched` ou `review`: o modelo genérico continua não homologado.

Sem horário medido, o resultado é inconclusivo por relógio; não é “aguardando venda” e não associa cupons próximos. “Aguardando informações da venda” só se aplica quando relógio e cobertura independentes permitem buscar a venda correta, mas ela ainda não existe no snapshot. Ausência temporária não vira divergência.

## Prova necessária e produtor ainda ausente

`pdv_temporal_timing_proofs` é um contrato de consumo de medições autorizadas, não um mecanismo de produzir essas medições. O fluxo nativo atual envia imagens relativas e horários não verificados; **ainda não existe produtor operacional homologado dessas provas para os JPEGs temporais**. A presença da tabela não fecha essa lacuna.

Para uma prova ser utilizável, ela precisa:

- Ser registrada no servidor e aprovada separadamente, com referência de autorização; nunca aprovada pelo upload, cupom ou cliente.
- Estar ligada à organização/sessão/digest exatos e à calibração existente, aprovada, não revogada, da câmera/terminal/filial/perfil/zona atuais.
- Vincular cada imagem, em ordem, ao SHA-256 armazenado e ao horário UTC observado a partir dos PTS calibrados. Primeiro deslocamento precisa ser zero; o primeiro horário deve coincidir com `first_frame_at`. Diferença relativa máxima de 2 ms.
- Estar dentro da validade de 24 horas da medição, com incerteza de no máximo 1 segundo. Horários solicitados de clipe, `Date.now()` do Agent, recebimento HTTP ou horário do cupom não substituem essa medição.
- Ter confirmação independente de sessão completa e referência de cobertura. A declaração de cobertura incompleta enviada pelo Agent continua incompleta; essa prova não a promove para completa. Lacunas de amostragem acima de 500 ms seguem inconclusivas.
- Ter confirmação explícita de semântica de unidades com referência ao protocolo/catálogo autorizado para comparar quantidades. Quantidade inteira pode ser peso; integralidade matemática não comprova unidade física.

Não há rota de aprovação ou preenchimento automático. Alterações de fatos de mídia não são concedidas ao papel de serviço depois da inserção; ele só pode atualizar aprovação/revogação. Preparar e homologar um produtor de relógio/PTS confiável é trabalho restante antes da associação real.

## Resultado e revisão

O painel apresenta movimentos citados e número de trajetórias como observações parciais; isso não é total de produtos da compra. Quantidades comparativas só aparecem quando horário, cobertura, unidade e unicidade foram validados; mesmo assim o resultado é experimental/inconclusivo enquanto o modelo não estiver homologado.

Venda de outro terminal é recusada. Cancelamento parcial subtrai somente itens cancelados; estorno, ausência de registro de pagamento ou zero total permanecem inconclusivos. Se outra sessão pode corresponder à mesma venda — inclusive sessão sem tempo verificado que não pode ser descartada — nenhuma associação é exibida. O painel invalida comparação se o snapshot atual mudou desde o cálculo.

Sessões revogadas/inválidas antigas recebem adiamento limitado e não bloqueiam para sempre as compras seguintes. O servidor continua verificando autorização antes de processar e persistir.

## Ponte de captura local

O config autenticado entrega `integrationCaptureZone` separado da capability estrita, somente para câmeras já autorizadas e com o novo gate ligado. Campos: `version`, `zoneId`, `profileId` e `polygon` normalizado validado no servidor. Geometria sozinha não autoriza captura. O consumidor nativo deve revalidar a capability atual e falhar fechado se a geometria faltar.
