# Ideal Life — preparação objetiva do teste controlado

O instalador diagnóstico está preparado em código na branch `feature/pdv-integration-agent`, commit `ae91c451f1b7f8de5903b0aab08bb3261986a188`. Não há EXE novo validado nem autorização para apresentá-lo como conciliação automática homologada.

## Bloqueio atual da compilação

A consulta ao GitHub Billing nesta rodada mostrou toda a quota incluída de compute e storage consumida e orçamento Actions de US$ 0 com `Usage blocked`. Não foi alterada cobrança nem disparado build que já se sabe bloqueado. O workflow manual está preparado na branch e não escreve no canal oficial/Store. A liberação de gasto precisa de autorização explícita do responsável; sugerir teto pequeno, com bloqueio mantido no limite, nunca remover o limite silenciosamente.

Depois da liberação, abrir o workflow já registrado `Build MonitorIA Agent 1.0.6 Windows PILOT (signed, no release)`, selecionar **feature/pdv-integration-agent** e executar uma vez. O encaminhamento desta branch chama o workflow novo do mesmo commit, verifica fonte, testes, assinaturas, upgrade e preservação dos dados. Saída é draft privado, com EXE identificado pelo SHA, manifesto e verificador. Não reenviar URL privada inacessível ao cliente; baixar e verificar o arquivo antes da entrega autorizada.

## Estado operacional observado em leitura

- Organização: Dreams Food - Ideal Life, `551ce365-83ed-40b4-9b28-574e0adb228f`.
- Conexão PDV cadastrada e pausada; nenhum vínculo de câmera/terminal nem checkpoint habilitado.
- Câmera `Conferência Ideal Life`, `0d161b00-3643-4908-a40b-e22f90f16c2e`: sem pareamento e sem acesso operacional habilitado.
- Tabelas PDV Legal existem; tabelas `pdv_temporal_%` ainda não existem nesse ambiente.

Não criar nova conta/câmera por suposição. Não vincular automaticamente um dos dois caixas pela proximidade de horário.

## Menor implantação para coleta diagnóstica

1. Revisar e publicar o backend da branch `work/pdv-conferencia-temporal` no ambiente autorizado. Nenhum merge/deploy foi feito nesta rodada.
2. Aplicar, mediante autorização específica, somente a migration base `20261028134816_pdv_temporal_sessions_off.sql` para armazenamento/fila/evidências privadas. Ela inicia desligada. O piloto de coleta não precisa de tabelas de experimento CPU nem aprovações fictícias de calibração.
3. Conferir os consentimentos/inventário/organização já configurados. Habilitar o gate temporal apenas da organização acima e as flags do backend temporal/retention no ambiente aprovado. Manter `PDV_TEMPORAL_RECONCILIATION_ENABLED` desligada até a etapa correspondente estar preparada. Não inventar referências de autorização ou unidades.
4. Conectar o computador pelo pareamento existente; confirmar vídeo real, perfil e zona do caixa. Selecionar o terminal correto no inventário confiável usando a identificação física/API autorizada. Confirmar direitos de monitoramento e vídeo pelo fluxo existente.
5. Usar `/api/pdv/temporal/readiness` como administrador autorizado para consultar preparação do schema, bucket privado, gate, câmeras autorizadas e último aceite. Essa consulta não chama IA nem habilita nada. Configuração não é homologação.
6. Instalar o EXE piloto somente após os gates Windows passarem. A atualização deve preservar pareamento/dados e manter um único serviço. Executar `pdv-pilot-info`, `pdv-pilot-readiness` e o verificador do pacote. O diagnóstico local não prova aceite no servidor.

## O teste possível e o que ainda falta

O caminho preparado captura atividade na zona, envia imagens ordenadas, interpreta uma sequência agrupada e apresenta trajetórias/movimentos citados e custo reportado no dashboard. A fila e as cotas limitam chamadas e reenvios. O painel foi ajustado para não depender das colunas opcionais de conciliação quando essa etapa está desligada.

O primeiro teste é controlado: uma compra por vez, anotação humana dos dez cenários, venda real recebida pelo fluxo existente e comparação manual da evidência. Registrar falhas de captura e janelas limitadas, além de acertos; ausência de sessão não prova ausência de compra. O custo temporal é adicional ao monitoramento comum; métricas não incluem máquina/armazenamento/tráfego nem preços ausentes do provedor.

A associação automática segura de venda e a contagem de compra completa continuam incompletas. A captura por atividade mantém cobertura incompleta e relógio não verificado. O observador de pacotes originais está em desenvolvimento isolado; não foi ligado ao pacote piloto para mascarar essa lacuna. Nunca apresentar o teste diagnóstico como produto homologado ou acusar cliente de furto/fraude.
