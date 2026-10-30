# Captura de atividade PDV independente de acontecimentos comuns

Estado em 28/10/2026: fonte implementada, **aguardando homologação real**. Nenhum instalador ou release foi distribuído. Esta captura não é um detector homologado de pessoas/produtos.

## Caminho implementado

Com `MONITORIA_PDV_TEMPORAL_ENABLED=true` e `MONITORIA_PDV_ACTIVITY_ENABLED=true`, o Agent de integrações usa a timeline de vídeo que já está aberta. Um consumidor separado recebe os pixels gray 160×90 já decodificados, no máximo a cada 250 ms. A assinatura comum continua no intervalo original e não é aberta uma segunda conexão de câmera.

O servidor precisa enviar `integrationCaptureAssignment` e `integrationCaptureZone={version:1,zoneId,profileId,polygon}` pela configuração autenticada. São exigidos autorização vigente, direitos de monitoramento/vídeo e perfil/zona correspondentes. Não há fallback para quadro inteiro sem zona. O polígono é validado, inclusive auto-interseções, e mapeado ao letterbox da timeline usando dimensões reais do vídeo consultadas em segmento da geração atual.

Após dois segundos quietos, três amostras consecutivas de atividade na zona abrem uma janela temporária com UUID próprio. O detector usa diferenças locais de pixels e compensa variação uniforme de luminosidade. Não identifica pessoas, produtos, marca, SKU ou pagamento. Oito segundos sem atividade encerram a janela; 180 s força corte. Lacunas superiores a 500 ms, mudança de geração, interrupção, alteração de zona/perfil ou expiração da capacidade invalidam continuidade.

A janela gera um clipe diretamente da timeline e o coloca na fila privada durável de reenvio. Não é criado acontecimento comum falso, não é necessário pedido de clipe vindo do backend e o vídeo comum não é reenviado à IA pelo caminho legado quando o modo de atividade está habilitado. O helper `pdvCaptureMode` escolhe um único produtor.

## Limites e isolamento

- Quatro câmeras autorizadas acompanhadas por processo.
- Uma janela pendente e uma montagem em execução globalmente.
- Pelo menos 60 s entre janelas admitidas por câmera e no máximo 12 por câmera/hora.
- Prazo de 30 s para admissão/renderização opcional; o worker usa o limitador de vídeo existente, libera proteções e limpa apenas seu próprio diretório temporário.
- Outbox mantém os limites já documentados: 50 clipes/500 MiB, 24 h, oito tentativas. Mudança de autorização durante amostragem é retryable, não causa exclusão como se fosse lacuna do vídeo.
- OFF não cria assinaturas, filas ou conexão adicional. Falhas opcionais não mudam a conclusão dos clipes comuns.
- Contadores locais sem imagens/segredos mostram janelas capturadas, limites, backpressure, falhas e processamento de atividade. Não são um ledger financeiro persistente.

Limites/cortes podem deixar compras sem análise. A ausência de janela não prova ausência de compra. Um cliente parado, produto pequeno/oculto ou movimento rápido pode não disparar atividade suficiente. O primeiro período após início/reconexão aguarda segmentos de vídeo e aquecimento; não há alegação de cobertura retroativa.

## Evidência e limites de precisão

Todas as sequências continuam com `clock.status=unverified` e `coverage.sessionComplete=false`. Parar de mover não prova que uma compra começou/terminou nem que a câmera registrou todos os produtos. O backend mantém estados inconclusivos. A amostragem posterior continua limitada a 64 imagens; sequências longas podem ter intervalos maiores que 500 ms. Não mudar essa declaração para habilitar artificialmente uma comparação de unidades.

Não há modelo generativo por quadro: a detecção de atividade é CPU local; a chamada agrupada ocorre no backend depois do envio, dentro de suas cotas. A fila pode repetir a extração local de imagens em um retry.

## Verificação reproduzível

- `node --import tsx --test test/agent-integration-*.test.ts`: 38 aprovados nesta rodada.
- `tsc --noEmit -p agent/tsconfig.json`: aprovado.
- Vídeo sintético decodificado por FFmpeg abriu e encerrou janela sem acontecimento comum.
- Teste de timeline com decoder sintético verificou um único processo compartilhado, consumidor temporal mais frequente e ritmo comum preservado.
- Cenários cobrem duas câmeras, backpressure, mudança de zona, restart/generation, expiração, ausência de efeitos OFF e exclusividade de produtor.

Medição sintética isolada do detector: 2.000 quadros gray 160×90, 185 ms de parede, 201 ms de CPU, aumento de RSS de 31.911.936 bytes durante a execução rápida; zero chamadas pagas. Isso exclui decodificação da câmera, montagem, JPEG, upload, mascaramento e IA. Não é medição de hardware do cliente nem comprovação de precisão ou memória em regime estável.

A prova restante depende de vídeo autorizado da Ideal Life e da avaliação de segmentação/contagem real. Esta etapa entrega captura de atividade independente; não entrega prova de sessão completa de compra.
