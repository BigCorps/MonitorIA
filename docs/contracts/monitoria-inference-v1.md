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
