# Diagnóstico Linux — paridade de captura temporal PDV

Estado: **fonte para build local sob demanda, NÃO implantada**. O Agent comum
MonitorIA 1.0.6 em Linux usa `agent/src/index-v106.ts`; o piloto Windows
compila `agent/src/index-v106-pdv-pilot.ts`. Ambos usam o Core compartilhado.
O segundo habilita um produtor opcional de sequências de atividade, com até
64 imagens **por sequência temporal**, distinto dos **4 quadros por evento**
do plano Detalhado comum (`agent/src/plans.ts`).

O arquivo `agent/src/index-v106-pdv-pilot.ts` é multiplataforma: não há
necessidade de duplicar o detector Windows no Linux. Para verificar a paridade
com Linux, sem instalação nem publicação:

```bash
# Executar no clone de revisão, nunca em produção:
npm ci
bash scripts/pdv/build-linux-diagnostic-pilot.sh
```

Este procedimento compila a variante Linux para a arquitetura local e
executa autotestes, incluindo a identificação de `pdv-pilot-info`; **não**
modifica o serviço `monitoria-agent`, sua fila, token, pareamento, câmera,
firewall, binário oficial ou links de download. É necessária validação
separada de FFmpeg empacotado, upgrade-safe, rollback e distribuição.

## Bloqueios de homologação Dreams Foods

- A conexão TabletCloud permanece em `paused`; os endpoints de diagnóstico
  de vendas **não importam nem validam cupons com as imagens**.
- O backend de produção tem 0 vínculos e o índice único atual admite somente
  um terminal por câmera. A Ideal Life usa **uma câmera com duas zonas**;
  ampliar isso requer mudança coordenada, testes e migration sob aprovação.
- Gates e atribuições temporais do servidor devem autorizar organização,
  câmera, zona, terminal, janela e direitos de vídeo; não ativá-los somente
  porque este binário existe.
- Não confundir janela de movimento com venda: clocks, cobertura,
  quantidades/SKUs e provedor ainda exigem homologação, com resultados
  inconclusivos quando faltar evidência. Nunca habilitar conciliação sem
  confirmar autorização formal e física das zonas.
- A gravação normal do Agent 1.0.6 Linux e os Avisos devem permanecer
  inalterados até um piloto controlado e com caminho de reversão.

O teste `test/agent-pdv-linux-temporal-parity.test.ts` trava esses
contratos sem exigir qualquer conexão real ou carga paga de IA.
