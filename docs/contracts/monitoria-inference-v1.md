# MonitorIA Inference — proposta de contrato v1

**Estado: proposta para integração; ainda não há serviço nem chamada de produção.** A versão deve ser acordada com o projeto independente antes de ser tratada como contrato canônico definitivo.

## Trabalho

Um trabalho é identificado por `jobId` estável e idempotente dentro de `organizationId`. Deve conter `contractVersion: "1.0"`, `organizationId`, `cameraId`, `sessionId` ou `eventId`, `analysisType`, `priority`, `deadline`, `zone`, `evidence` e `sequence`. A autorização deve ser verificada no emissor e no serviço para a organização, câmera, sessão e cada evidência; identificadores não constituem autorização.

`evidence` contém exclusivamente IDs ou referências privadas de acesso temporário autorizadas, nunca RTSP, credenciais, URLs permanentes ou vídeo público. Cada elemento da sequência informa a referência correspondente, instante com fuso explícito, ordem e duração ou posição temporal. Incluir a zona e o tamanho/referencial das coordenadas; registrar lacunas conhecidas. O prazo é absoluto, com fuso explícito. Nenhum conteúdo bruto deve aparecer em logs.

## Resultado

O resultado associa `contractVersion`, `jobId` e organização e informa `status` (`completed`, `inconclusive`, `failed`, `expired`), evidência temporal, observações ordenadas com nível de confiança, cobertura e motivos de incerteza. Quando aplicável, separar contagem, classe provável e SKU comprovado; o cupom não prova a identidade visual de um item. Não incluir reconhecimento facial ou identificação de pessoa. Resultado inconclusivo nunca vira divergência automática.

Metadados mínimos: provedor, modelo e versão, duração, quantidade de quadros processados, uso e unidade de consumo, preço quando conhecido e versão da política de custo. Não presumir que tokens ou duração tenham preço conhecido. Limitar tamanho e retenção, e proteger tanto requisição como resposta por autenticação de serviço e autorização de tenant.

## Operação

Retries usam o mesmo `jobId`; payload diferente com o mesmo ID deve ser recusado. Fila, lease e fencing devem impedir que workers antigos gravem sobre resultados novos. Aplicar prazo, limites de concorrência e orçamento por sessão. Falha do provedor, sequência ausente ou incompleta e expiração geram estado inconclusivo, sem repetir chamadas indefinidamente. Nenhuma implementação deste documento ativa modelos, jobs, infraestrutura ou integração PDV.

## Revisão de compatibilidade com o projeto paralelo — 27/10/2026

Revisão de código realizada contra [MonitorIA-Inference `dd9dc23322a1b851c47486bcfad40c01d8e4d862`](https://github.com/BigCorps/MonitorIA-Inference/tree/dd9dc23322a1b851c47486bcfad40c01d8e4d862), especificamente `README.md`, `src/pdv_contract.py` e a árvore de arquivos. **É revisão técnica entre os repositórios, não confirmação de acordo/publicação pelo mantenedor do serviço.** Nenhum request, imagem ou segredo foi enviado ao serviço. O PDV local desta branch não depende dele.

Diferenças observadas:

| Tema | Proposta PDV | Implementação paralela inspecionada | Decisão para piloto |
|---|---|---|---|
| Evidência | IDs ou referência privada autorizada | Validador PDV parcial: 1–4 IDs; API de análise usa imagens inline provisórias | Não enviar vídeo/quadros ao serviço |
| Sequência | Quadros ordenados, posição/duração, lacunas | Um elemento por evidência, apenas `evidenceId`, `capturedAt`, `index`; igualdade temporal aceita | Não demonstra cobertura de compra |
| Zona | Coordenadas e referencial explícitos | Objeto opaco limitado a 4 KiB | Zona precisa de esquema validado antes de interoperar |
| Resultado | Contagem, confiança, cobertura, consumo e incerteza | Runtime local sempre inconclusivo; `/health/ready` retorna 503 | Sem promoção/fallback automático |
| Operação | Lease, fencing, prioridade e recuperação | Fila de uma instância, ledger SQLite e imagens não preservadas | Não usar como fila distribuída PDV |

### Proposta de perfil temporal para a próxima revisão (ainda não aceito)

Não ampliar silenciosamente os quatro IDs do validador `1.0`. Um perfil futuro deverá versionar explicitamente o envelope/esquema, com migração e teste de compatibilidade nos dois repositórios. Campos mínimos adicionais:

- `scope`: organização, filial `37766`, terminal, câmera, zona/perfil/revisão e sessão; autorização do solicitante e de cada evidência verificada fora do corpo. IDs ou manifesto local não concedem permissão.
- `session`: início/fim com offset, encerramento observado, calibração de relógios (offset, incerteza, data, origem) e versão da janela de associação.
- `evidence`: referências privadas por clipe, hash SHA-256, tamanho, duração medida, primeiro PTS e início absoluto **verificado**; distinguir horário solicitado, reportado e medido. Nenhuma URL aceita diretamente como destino de rede; emissor resolve evidência após autorização e controle de retenção.
- `sequence`: ordem estrita e posição temporal em cada clipe; não duplicar quadros para preencher lacuna. Registrar intervalos ausentes, sobrepostos e descartados. Limites explícitos de bytes/pixels/quadros/duração, incluindo início e fim da compra.
- `model`: identidade/versionamento/digest, origem/licença do código e dos pesos, runtime/backend, estado de homologação por câmera/catálogo/cenário. GPU é capacidade separada e não garantia de precisão.
- `result`: `inconclusive` se cobertura, rastreamento, calibração, unidade comercial, pagamento ou associação única não estiverem comprovados. Separar `observedUnits`, `probableVisualClass` e `verifiedSku`; um código do cupom nunca preenche `verifiedSku`. Nunca usar linguagem acusatória.
- `usage`: contadores reais, CPU/wall time, memória, tentativas/reservas e chamadas por provedor; custo por sessão com moeda, tarifa/versão e base de cálculo. Preço desconhecido deve ser `null`; US$0 de chamadas não significa custo zero de execução. Consumo de uma tentativa perdida precisa de reserva conservadora.
- `revision`: job ID + hash de conteúdo idempotente; correção de timeline ou venda tardia exige revisão explícita. Fence e prazo impedem resposta velha de sobrescrever revisão nova. Limites agregados por sessão não podem ser contornados mudando job ID. Cancelamento/timeout deve encerrar ou isolar processamento, não apenas descartar resposta.

Critérios para aceitar o serviço: schemas estritos compartilhados, testes de organização A/B e evidência expirada, resposta fora de ordem/escopo, falha/restart, payload trocado com ID igual, timeout com subprocesso em execução, consumo e dez cenários do [runbook do piloto](../pdv-legal/CPU-PILOT-RUNBOOK.md). Acrescentar homologação real antes de afirmar contagem/SKU; fixtures e mock não bastam.

### Implementação independente disponível

`src/pdv-legal/pilot-manifest.ts` define o manifesto **local** de avaliação (não é o envelope remoto `1.0`); `pilot-pipeline.ts` reaproveita leitor FFmpeg, cobertura, passagens e conciliação. `scripts/pdv/pilot_queue.py` oferece spool durável de um host com fencing e limite por sessão. O painel exporta dados minimizados autorizados e consulta relatórios locais **sem persistir conclusão nem ativar processamento em produção**. O detector genérico atual força status final inconclusivo. Ausência de câmera/vídeo/modelo homologado continua bloqueando o piloto real.
