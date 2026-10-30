# Publicação coordenada do piloto Windows — 30/10/2026

Estado: código consolidado para publicação; **aguardando homologação real**.
Este documento substitui as afirmações de disponibilidade dos relatórios históricos
que ainda descrevem o instalador como não compilado. Não substitui seus limites técnicos.

## Fontes e distribuição

- Base web: main `6f1e36b7ebaedf45c0910242ac77b3e424f3357f`.
- Backend temporal: `work/pdv-conferencia-temporal`, `094be472c5d50acdc2ebfc93fee786f8ba945a62`.
- Fonte nativa específica: `feature/pdv-integration-agent`, `b0136683ea9ba6d8fcce61ae5ce585545d3f0937`.
- Instalador já assinado e publicado: `MonitorIA-PDV-Pilot-1.0.6-b0136683ea9b.exe`.
- SHA-256: `bfde844b06c9f189c7facf7781e4b45f2a877be32a8adf950f167b41e00c64ca`.
- Release: https://github.com/BigCorps/MonitorIA-Downloads/releases/tag/pdv-pilot-b0136683ea9b-40868863727
- Build Windows validado: 40868863727; transferência: 40870376602.
- Janela de distribuição/verificação do pacote: até 05/11/2026 08:57 de Brasília;
  não representa desligamento do serviço instalado.

Existem dois downloads Windows: comum e piloto de integrações. Os entrypoints,
URLs de download e workflow Windows comum foram preservados. O piloto atualiza
um único serviço na máquina; não instala dois Agents lado a lado. Não há novo
build ou troca do EXE nesta consolidação. Android permanece prévia separada,
sem incorporar a PR #88 em desenvolvimento.

## O que o merge entrega

Captura opcional de atividade e fila local limitada; atribuição autorizada de
câmera/terminal/zona; upload temporal privado e idempotente; fila durável no
backend atual; interpretação agrupada; painel/evidências no dashboard;
contabilização do consumo reportado e conciliação conservadora com vendas
atrasadas. O caminho CPU/host separado permanece experimental e não é requisito.

Não há prova de compra completa, precisão visual medida nem relógio autoritativo
para associação automática. Cobertura incompleta e horário não verificado devem
continuar produzindo resultado inconclusivo. Nenhum SKU é inferido do cupom.

## Checkpoint de ativação, separado do merge

Não aplicar migrations, alterar flags ou habilitar dados de produção por causa
do merge. Revisar o schema instalado e os gates atuais antes de executar:

1. Para coleta diagnóstica, revisar/aplicar somente a migration base
   `20261028134816_pdv_temporal_sessions_off.sql`, com autorização específica.
   Demais migrations experimentais/conciliatórias não são pré-requisito dessa coleta.
2. Validar consentimentos e inventário existente da organização Ideal Life
   `551ce365-83ed-40b4-9b28-574e0adb228f`, sem criar referências fictícias.
3. Preparar os gates API/organização, cron de recuperação e retenção descritos em
   `CURRENT-STACK-TEMPORAL-STATUS.md`; conciliação automática permanece OFF.
4. Cliente instala a variante Windows de integrações, pareia pelo fluxo existente
   e vincula fisicamente câmera, perfil, zona e terminal correto. Não escolher
   terminal por proximidade de horário. Preservar conexão pausada conforme contrato.
5. Administrador consulta `/api/pdv/temporal/readiness`; confirmar aceite de sequência,
   resultado e evidência privada no dashboard. Essa consulta não ativa nada.
6. Executar os dez cenários anotados com vídeo e venda reais. Medir latência,
   contagem, inconclusivos, CPU/RAM, bytes, tokens e custo por sessão. Custos
   não reportados não são zero. Excluir máquina/tráfego não medidos da soma conhecida.

Reversão operacional: desligar gate temporal e observar expiração das atribuições
antes de trocar o programa. Preservar fila e dados; não desinstalar para rollback.
Standard/VIP, Ling/Luna, Pesquisa IA, Avisos, faturamento e downloads comuns seguem
seus contratos existentes.
