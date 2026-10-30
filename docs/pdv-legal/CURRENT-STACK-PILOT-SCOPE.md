# Escopo corrigido — conferência PDV na infraestrutura atual

Direção confirmada pelo responsável: o piloto deve funcionar na MonitorIA atual
para quem tem integração conectada. Não depende de host Linux dedicado, VM,
Python/OpenCV em servidor próprio ou projeto MonitorIA Inference. Esses caminhos
permanecem experimentos separados e não podem bloquear o piloto comercial.

## Fluxo a implementar

1. Agent autorizado extrai sequência temporal ordenada do vídeo local, sob limites
   próprios de captura, tamanho, retenção e recursos. Não enviar RTSP ao servidor.
2. Endpoint específico PDV valida organização, câmera, terminal, zona, direitos,
   consentimento e evidências privadas, com idempotência por sessão.
3. Fila do backend atual processa a sequência com os provedores já utilizados,
   em chamadas agrupadas e limitadas por sessão; não uma chamada por quadro.
   Medir consumo efetivo, tentativas e falhas, sem inferir preço desconhecido.
4. Conciliação normalizada existente trata venda atrasada, cancelamento parcial,
   devoluções, ambiguidades e falta de evidência sem acusação automática.
5. Resultado e evidência aparecem no dashboard existente. Homologação real
   confirma precisão e custo; simulação não constitui comprovação no caixa.

## Por que é um contrato específico

Os provedores de visão e a ingestão comum de eventos limitam entrada a quatro
imagens com rótulos fixos. Ampliar esse limite global mudaria Standard/VIP e não
resolveria rastreamento temporal. A sequência PDV precisa de contrato/entrada e
método de provedor próprios, preservando o monitoramento comum. Reutilizar
clientes/credenciais atuais exclusivamente no servidor, não no Agent.

## Estado atual

Este documento corrige o escopo, não declara o fluxo implementado. Os módulos
CPU, loop Linux e preflight existentes são opcionais/experimentais. Não há
alteração de modelo, chamadas pagas, deploy, migration, secrets ou main nesta
correção. Captura/contrato temporal PDV, processamento agrupado no backend atual
e conexão automática com conciliação ainda precisam ser concluídos.
