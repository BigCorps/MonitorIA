# PDV temporal no sistema atual — 28/10/2026

Estado: **em implementação; aguardando homologação real**. Não há precisão de caixa comprovada nem habilitação em produção.

## Caminho implementado

O Agent de integrações agora pode observar atividade na zona autorizada usando os quadros já decodificados pela timeline, sem segunda conexão de câmera. Esse caminho abre janelas temporárias e monta clipes independentemente dos acontecimentos comuns. O modo legado de clipe e o modo por atividade são mutuamente exclusivos para evitar análise duplicada. Ambos extraem até 64 imagens ordenadas com FFmpeg local e usam `/api/agent/pdv/sequences`. O backend recebe somente JPEGs e referências relativas; não recebe RTSP ou caminhos locais. O Agent comum permanece com o recurso desligado. Implementação nativa: branch `feature/pdv-integration-agent`, commit `77bc139994faae80bc7dc7cbc92c5f4706286bd6`; limites e testes em `NATIVE-ACTIVITY-CAPTURE.md`.

A rota verifica organização, local, câmera, terminal, zona, autorização formal e direitos de vídeo. Uma reserva durável limita uploads antes da primeira gravação. Os bytes são imutáveis e vinculados por SHA-256. O bucket privado tem política restritiva independente das políticas legadas.

O processamento usa o runtime web atual e o provedor Ling já integrado, com uma chamada agrupada por tentativa, até três tentativas duráveis, uma execução simultânea por organização e prazo limitado. Não depende de uma máquina Linux dedicada, Python ou MonitorIA Inference. O cron existente recupera trabalhos registrados. Uso e custo reportados pelo provedor são preservados; ausência de preço não significa custo zero.

Antes da IA, o servidor mascara em preto os pixels fora do polígono autorizado. Perfil/zona/hash ficam vinculados ao resultado; alterações invalidam reuso e apresentação. Polígonos inválidos bloqueiam a chamada. Redimensionamento para respeitar o orçamento de imagens pode reduzir detalhes de produtos pequenos.

O dashboard de acontecimentos apresenta até cinco sessões experimentais para administradores autorizados, com imagens privadas de acesso curto. As evidências expiram em 24 horas; a limpeza também contempla uploads parciais reservados, sem apagar o histórico de tentativas/consumo.

## Gates de implantação — todos desligados por padrão

- Migration nova: `20261028134816_pdv_temporal_sessions_off.sql`. Foi testada em Postgres isolado; **não aplicada em produção**.
- Conciliação: migration `20261028190243_pdv_temporal_reconciliation_off.sql` e `PDV_TEMPORAL_RECONCILIATION_ENABLED=true`, também desligados/não aplicados.
- Backend: `PDV_TEMPORAL_API_ENABLED=true`, além das autorizações existentes `PDV_LEGAL_PILOT_CONFIG_ENABLED`, `PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED`, `PDV_LEGAL_INTEGRATION_SCOPE_VERIFIED`, organização piloto e inventário autorizado de terminais. Não preencher valores por suposição.
- Banco: registro explicitamente habilitado em `pdv_temporal_gates` para a organização autorizada.
- Agent específico: `MONITORIA_PDV_TEMPORAL_ENABLED=true`. Fonte separada na branch `feature/pdv-integration-agent`; nenhum instalador publicado nesta rodada.
- Captura independente: `MONITORIA_PDV_ACTIVITY_ENABLED=true`, com geometria autorizada na configuração. Até quatro câmeras, uma montagem e uma janela pendente; máximo de 12 janelas por câmera/hora, com intervalo mínimo de 60 segundos. Limites podem deixar compras sem análise e não representam cobertura integral.
- Recuperação: cron PDV existente com `PDV_LEGAL_CRON_ENABLED=true` e autenticação por `CRON_SECRET`.
- Limpeza: `PDV_TEMPORAL_RETENTION_ENABLED=true` no cron de retenção existente.

Os gates não substituem os vínculos e consentimentos. O estado `paused` da conexão e os vínculos `draft` seguem o contrato piloto existente; não representam autorização para alterar o cadastro em produção.

## Lacunas ainda abertas

1. A captura independente de atividade está implementada, mas atividade não comprova presença de cliente/produto nem sessão completa. Falta validar segmentação, continuidade e contagem no caixa real. As sequências permanecem com cobertura incompleta; não declarar que a compra inteira foi observada apenas porque o movimento parou.
2. A fonte do Agent específico agora contém fila local persistente: até 50 clipes/500 MiB, 100 MiB por clipe, oito tentativas e validade de 24 horas. Usa token/autorização atuais em cada reenvio e não grava credenciais. A limpeza local ocorre enquanto o recurso está habilitado; desabilitá-lo exige observar a remoção dos clipes remanescentes. O instalador dessa fonte ainda não foi distribuído nem homologado.
3. As imagens são amostradas, com lacunas declaradas e cobertura incompleta. A contagem experimental não é uma medição homologada; nenhum SKU é deduzido do cupom.
4. A conciliação determinística agora está conectada ao cron e ao painel, com revisões persistidas e testes de venda atrasada sem nova IA. **O produtor de prova autoritativa de horário para os JPEGs ainda não existe no fluxo operacional**; o relógio recebido do Agent permanece não verificado. Logo, ligar a câmera não implica associação automática real. Detalhes e gates: `CURRENT-TEMPORAL-RECONCILIATION.md`.
5. Faltam execução autenticada completa em homologação, compatibilidade real da quantidade de imagens com o provedor, vídeo autorizado do caixa e a venda correspondente da API.
6. Faltam medição real de precisão, falsos positivos/inconclusivos, latência, CPU/RAM, custo por sessão e custo de armazenamento/tráfego. Testes com provedor simulado não são homologação visual.

## Verificação desta rodada

- Oito testes novos de configuração de zona, conciliação e Postgres; um teste integrado sintético cobre armazenamento, fila SQL, máscara real, adapter de IA com provedor simulado, concorrência, reenvio e consumo persistido.
- Suíte PDV final desta rodada: **217 aprovados, um opcional ignorado**. Regressão Ling/VIP anterior: 33 aprovados.
- 38 testes nativos de integração e 15 regressões de timeline/movimento aprovados. Incluem vídeo sintético, reinício, duas câmeras, alteração de zona, backpressure e produtor único.
- TypeScript web e Agent verificados localmente. Não foram feitos builds de distribuição, chamadas pagas de IA, alterações de secrets, migrations aplicadas ou merge na main.

Para a demonstração comercial, só apresentar o fluxo como funcional após fechar as lacunas acima. A interface mantém revisão/inconclusivo e nunca acusa furto ou fraude.

## Medição comercial do piloto

`GET /api/pdv/temporal/metrics?from=<ISO-com-fuso>&to=<ISO-com-fuso>` disponibiliza resumo administrativo restrito à organização piloto e ao gate habilitado. Período máximo de 31 dias e até 1.000 sessões; períodos maiores devem ser reduzidos, nunca retornam total truncado como completo.

O resumo separa tentativas duráveis, chamadas com consumo reportado, tokens, soma dos custos reportados e sessões com custo desconhecido. A soma conhecida é limite inferior quando há tentativa perdida ou preço ausente. Não inclui computador, armazenamento, tráfego, tributos ou precisão medida. Esse dado prepara a avaliação comercial; não define preço de venda automaticamente.
