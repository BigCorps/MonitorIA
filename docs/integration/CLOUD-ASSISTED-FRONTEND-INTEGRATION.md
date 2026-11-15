# Integração com onboarding dual-route — 15/11/2026

Backend preservado sobre `a721f41880a7fed1bcedc79c2a972f0d1e8189d5`. Frontend inspecionado por Git, sem merge: `feature/onboarding-dual-route`, **`4f25d19201eadc0fd1230a9be16538e991766f5c`**. A main consultada continua `ffbf079211a658e76069b4b59979d498b4665ac4`. Nenhum componente do Claude foi copiado ou duplicado.

## Diferenças e resolução

| Fronteira       | Frontend do Claude                                                | Backend / adaptação                                                                                                                                                                                                                     |
| --------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Versão          | `onboarding-dual-route.v1`                                        | API capabilities v1; adaptador em `src/cloud-assisted/dual-route-gateway.ts` implementa estruturalmente a interface original                                                                                                            |
| Escolha         | `local_computer`, `cloud_assisted`                                | Local segue fluxo atual. `systemKind=vms` vira `mode=vms_assisted`; demais tipos viram cloud_assisted                                                                                                                                   |
| Intake          | marca, modelo, app, empresa, visualização, quantidade 1–64, notas | Estes textos permanecem no navegador/handoff atual. Não são enviados/persistidos pela nova API. A fila registra solicitação, não inventário completo. Operador coleta contexto pela conversa existente                                  |
| Local           | Gateway não recebe ID no método submit                            | Factory recebe `siteId` autorizado do contexto do painel; não inferir org pelo cliente nem usar ID fixo                                                                                                                                 |
| Idempotência    | Ausente no intake                                                 | Factory recebe UUID estável `idempotencyKey`, mantido por intenção/local no estado do formulário. Mesmo UUID no retry; não regenerar em cada clique                                                                                     |
| Protocolo       | Cliente não informa protocolo                                     | Sempre `other` na solicitação. Operador usa nova ação qualify com protocolo efetivamente verificado. `resolved_protocol` é separado do protocolo original para preservar replay                                                         |
| Submit          | registered(snapshot), handoff ou rejected                         | POST `/api/onboarding/cloud-assisted` retorna receipt; adaptador faz GET e só devolve registered se houver snapshot real. POST aceito + GET falho devolve rejeição recuperável: manter a chave, repetir GET/submit, sem duplicar pedido |
| Status          | getStatus sem parâmetros                                          | Factory mantém requestId do receipt; pode receber requestId ao restaurar. Sem ID seleciona solicitação ativa mais recente **do local exato**, nunca de outro local                                                                      |
| Primeira imagem | first_image, camerasWithImage                                     | GET expõe apenas captured_at de evidência ready não excluída, da câmera/org vinculadas. Não retorna URL, endereço ou segredo. Zero imagens não vira first_image                                                                         |
| Prontidão       | ready libera escolha do teste                                     | Exige estado pronto + readiness viva + imagem real. Nova migration exige evidência também na validação administrativa. Nenhum relógio é iniciado pelo gateway                                                                           |
| Quantidade      | Intake permite 64; trial mantém 24h/1 e 60m/até6                  | Piloto administrativo ainda é uma solicitação/câmera ativa por local original. Não transformar cameraCount em 64 criações, capturas ou chamadas de IA                                                                                   |
| Flags           | `MONITORIA_ONBOARDING_DUAL_ROUTE` server-only, OFF                | Preservada na outra branch. Nova `MONITORIA_CLOUD_ASSISTED_GATEWAY_ENABLED` OFF por padrão; factory também exige enabled explícito. Nenhuma env foi alterada                                                                            |

| Estado backend                     | Snapshot frontend                                                    |
| ---------------------------------- | -------------------------------------------------------------------- |
| aguardando / diagnosticando        | requested; diagnosis continua exclusivamente preliminar no navegador |
| conectando                         | connecting                                                           |
| validando sem evidência            | connecting                                                           |
| validando com imagem comprovada    | first_image                                                          |
| pronto com readiness viva e imagem | ready                                                                |
| pronto degradado/sem imagem        | first_image se há imagem histórica, senão connecting; nunca ready    |
| incompativel                       | incompatible com mensagem amigável fixa                              |

`updatedAt` vem do serviço, não de um relógio inventado pelo adaptador. GET sem sessão, schema ausente ou erro retorna null; não promover estado por timeout ou diagnóstico preliminar. O frontend resolveCloudTimeline trata snapshot como **última etapa alcançada**: o adaptador segue essa semântica e só informa imagem/ready com evidência. Após reconexão o snapshot pode regredir para uma etapa de validação, sem perder câmera.

## Ajustes exatos no frontend, quando a integração das branches for aprovada

1. No ponto onde o componente existente recebe `CloudAssistedGateway`, importar `createCloudAssistedGateway` deste backend. Não criar outra tela, outro intake ou outra timeline.
2. O servidor mantém o gate original da página. Selecionar o novo gateway somente com **ambas** flags habilitadas no ambiente de homologação autorizado e com siteId existente. Com a flag nova OFF, manter `createConversationHandoffGateway` atual.
3. Passar siteId, UUID idempotente e opcional requestId do estado existente. Um UUID por intenção; em falha de leitura após receipt não iniciar outra intenção nem alegar ausência do pedido. Poll apenas enquanto página visível, intervalo mínimo 15 s, backoff em erro, sem streams de mídia nem requisições de IA.
4. Continuar chamando validateCloudIntake do frontend antes de submit. O adaptador permite o tipo original inteiro, mas só transporta três campos permitidos. Não ampliar o corpo da API para mandar notas ou credenciais.
5. Manter o botão e ação existentes de confirmação/início do trial depois de ready. Não chamar trial/start dentro do submit ou getStatus; não criar entitlement/cobrança no gateway.
6. No ambiente autorizado, testar usuário owner/admin versus viewer, duas organizações e dois locais do mesmo usuário, reload, POST repetido, desconexão e retorno de imagem. Reutilizar o preview privado já existente na branch do Claude. Esse teste de browser **ainda não foi executado**.

Prova de compatibilidade sem merge: `node scripts/verify-cloud-gateway-contract.mjs` lê o arquivo original pelo SHA acima em diretório temporário, compila uma atribuição para `CloudAssistedGateway` e apaga a cópia temporária. Nenhum contrato espelhado permanece no código.

## Operação e migrations

Nova ação no endpoint admin existente:

```json
{ "action": "qualify", "revision": 1, "protocol": "rtmp" }
```

Somente operador interno confirmado, em diagnosticando e antes de criar instalação. Depois, prepare usa resolved_protocol; o pedido original `other` e a chave idempotente permanecem válidos. Falta de certeza técnica segue suporte humano/unsupported, sem guess por marca.

Migrations já aplicadas no principal, com prefixos reconciliados e SQL preservado; não reaplicar:

1. `20261115173306_cloud_assisted_onboarding.sql` — lote original intacto.
2. `20261115173315_cloud_assisted_gateway_qualification.sql` — qualificação separada + evidência na validação de prontidão.
3. `20261115173324_cloud_assisted_trial_tracking_mfa_fix.sql` — correções P1 de trial/MFA.

[Mapa do histórico](CLOUD-ASSISTED-MIGRATIONS.md). O texto seguinte descreve a validação original; a integração posterior/P1 está em [CLOUD-ASSISTED-INTEGRATION.md](CLOUD-ASSISTED-INTEGRATION.md).

O adaptador foi testado contra respostas HTTP e SQL reais em banco descartável, inclusive replay depois de qualify. Isso não representa sessão Supabase real, browser integrado, deployment, operação da VPS ou câmera comercial homologada. Nenhuma dessas branches foi integrada à main ou uma à outra.
