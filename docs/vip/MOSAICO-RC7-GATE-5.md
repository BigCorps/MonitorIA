# RC.7 Gate 5 · Capacidade do Mosaico

Base `c711178fc3f28d51290b596937df7b3ddd7e0078`, branch `codex/vip-mosaic-rc7`.

## Administração e autorização

O painel interno `/dashboard/admin/vip-mosaic` exibe a autorização e o último diagnóstico por grupo. Cada política é vinculada ao projeto VIP de uma organização, com opção de restringir a uma instalação já pareada no local dedicado. A página usa a proteção interna existente. O cliente pode editar o próprio mapa até o limite autorizado. A gravação da política é exclusiva do backend e usa revisão para rejeitar alterações concorrentes.

O administrador configura o total de câmeras, o teto por grupo, de um a três grupos por instalação, orçamento em USD, duração e período de autorização. A configuração inicial do formulário usa 6 câmeras, 1 grupo e 60 minutos. Os estados são Configuração, Ativa, Pausada e Encerrada. O relógio da homologação começa na primeira ativação ou no início programado, o que ocorrer mais tarde. Pausar interrompe a operação e mantém o prazo original. Reduzir a autorização abaixo do mapa aplicado bloqueia o processamento nessa instalação até que a capacidade e o mapa voltem a ser compatíveis. A redução preserva mapas, câmeras, vínculos e histórico.

O heartbeat do Gate 2 e a consulta de configuração assinada retornam a revisão e o estado da autorização. A configuração e o envio de prévia continuam separados da reserva de IA. O backend revalida a política e o grupo na preparação do lote, na reserva, na conclusão e na publicação. Pausas e reduções passam a valer no servidor sem esperar a renovação do Agent. A janela e a duração podem ser ajustadas sem desconsiderar reservas antigas. A instalação segue usando a chave de pareamento existente.

A operação por contrato consulta o projeto VIP ativo, o vínculo de cada câmera e o direito efetivo ao Detalhado. A política local continua limitada à janela técnica e ao orçamento. Na conversão de uma homologação para contrato, a autorização de configuração e o pareamento são preservados. A ativação do contrato exige os direitos comerciais existentes. Preços, checkout e catálogo ficam fora da migração.

## Restrições auditadas

| Escopo | Origem e tratamento |
| --- | --- |
| Homologação antiga de 6 câmeras e 60 minutos | RPC `start_vip_mosaic_trial`, participantes de `trial_run_cameras`, projeto assistido e cadastro de grupos. Mantidos para organizações legadas. A política administrativa exclusiva do Mosaico permite outras quantidades e durações sem alterar os trials compartilhados. |
| Projetos e planos VIP legados | Os valores 12, 24 e 64 permanecem no cadastro antigo de pilotos. A nova autorização aceita valores inteiros de 1 a 64. Em modo contrato, ela se soma aos direitos comerciais de cada câmera, que continuam obrigatórios. |
| Grupo de 24 | A geometria, as posições no banco, a configuração assinada, o cadastro de grupo e o buffer de gravação passam a aceitar 64. Os pilotos legados continuam com o limite anterior. O orçamento de um grupo ou instalação não cresce automaticamente com o número de câmeras. |
| Grupos e câmeras totais | Até 3 sessões locais e 64 câmeras no projeto com a política administrativa atual. É possível restringir o número de grupos a 1 ou 2. O onboarding web continua editando uma origem por instalação. A coordenação das várias origens no site fica para o próximo gate. |
| Mapas e identidade | Mapa com até 64 recortes, coordenadas normalizadas, identidade por organização/instalação/origem, revisão assinada e confirmação explícita em caso de origem diferente. O editor avisa para recortes abaixo de 160 × 90 pixels. O máximo de trabalho permanece 960 × 540. Numa grade de 8 × 8, o recorte codificado mede aproximadamente 120 × 66 e pode ser insuficiente para reconhecer detalhes. |
| Lotes, requisições e efeitos | O Agent envia até oito eventos com três imagens cada. A API mantém o máximo de 12 eventos, 24 imagens, 2 MiB decodificados e cerca de 3 MiB por requisição. O SQL mantém seus limites de lote e 128 submissões por minuto por organização. O worker de efeitos continua limitado a quatro. |
| Fila e disco | Uma codificação por janela, um segmento aguardando processamento, buffer circular de até dois segmentos ou 32 MiB e 16 lotes locais confirmados por grupo. O Agent entrega os recortes renderizados em blocos de oito, libera temporários entre blocos e só cria novas evidências com pelo menos 512 MiB disponíveis. Os JPEGs do lote ficam abaixo de 80 KiB cada para caber no limite de transmissão. |
| Diagnóstico | A API e a persistência aceitam até 64 amostras por grupo e 40 KiB por relatório. Grupo, revisão e IDs das câmeras são verificados. O estado independente de captura e transporte continua disponível via heartbeat. |
| Retenção e orçamento | A finalização reutiliza a retenção do Detalhado e os limites de MP4 e JPEG. Cada chamada deve reservar orçamento antes de invocar a IA. Um custo desconhecido mantém a reserva. Nenhum novo volume de nuvem ou gasto do provedor é ativado durante a configuração. |

## Evidência de laboratório

Mosaicos dinâmicos do Chromium, 960 × 540 no processamento, com movimento em uma a cada quatro posições. O laboratório percorreu os quadros no formato da captura, detecção de movimento, buffer circular, FFmpeg, recorte individual, filas reabertas, requisições HTTP assinadas, reserva, recibo, verificação de integridade da mídia e finalização de eventos. Usou armazenamento HTTP local e respostas de IA sintéticas. Vídeos foram gerados e inspecionados pelo pipeline. A matriz usou relógio de quadros controlado. CPU e RSS na tabela correspondem ao processo do simulador de teste com PGlite e excluem Chromium e os subprocessos FFmpeg.

| Câmeras no grupo | Eventos | Fotos | MP4 | Processamento p95 por quadro | CPU do teste | RSS máx. | Mídia recebida |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 1 | 3 | 1 | 228 ms | 7,09 s | 1.050 MiB | 27.076 B |
| 4 | 1 | 3 | 1 | 129 ms | 6,02 s | 997 MiB | 28.907 B |
| 6 | 2 | 6 | 2 | 128 ms | 6,64 s | 1.055 MiB | 46.068 B |
| 9 | 3 | 9 | 3 | 135 ms | 6,74 s | 1.067 MiB | 59.016 B |
| 12 | 3 | 9 | 3 | 121 ms | 7,22 s | 1.058 MiB | 51.299 B |
| 16 | 4 | 12 | 4 | 169 ms | 6,79 s | 1.038 MiB | 57.003 B |
| 24 | 6 | 18 | 6 | 138 ms | 8,73 s | 1.110 MiB | 76.754 B |
| 32 | 8 | 24 | 8 | 235 ms | 9,25 s | 1.061 MiB | 97.170 B |
| 64 | 16 | 48 | 16 | 555 ms | 13,59 s | 1.035 MiB | 145.406 B |

No teste adicional com PostgreSQL 17 e PostgREST em loopback, o modo homologação persistiu a revisão de 64 quadros `ef12cadd-829a-4967-a067-2af1bfcd2d8d` com confirmação do Agent e zero recibos antes da ativação. A operação publicou 16 eventos, 48 fotos e 16 MP4. O relatório de todas as câmeras foi persistido com 17.038 bytes. Um desligamento simulado de sinal afetou somente a primeira câmera, que voltou a ser observada quando a imagem retornou. Uma desconexão HTTP preservou o lote para nova tentativa. A alteração abaixo do limite e a pausa bloquearam a operação sem remover o mapa. Foram registradas duas reservas sintéticas, totalizando US$ 0,02, e o lote seguinte foi adiado quando esse orçamento ficou comprometido. Não houve cobrança de IA.

Num cenário mais denso, 32 das 64 câmeras apresentaram movimento simultâneo. O mesmo banco e transporte publicaram 32 eventos, 96 fotos e 32 MP4 em quatro lotes. A fila de teste preservou 427.441 bytes de fotos e vídeos antes do envio. O receptor recebeu 590.042 bytes de mídia durante a campanha, inclusive a tentativa de integridade. O p95 por quadro desse ensaio foi 281 ms.

O teste de contrato com PostgreSQL e PostgREST registrou 64 câmeras distribuídas em dois grupos de 32 sem trial e publicou o mesmo volume de evidências. As duas origens foram exercitadas em sequência no laboratório. GPU, latência em cadência real, espaço em disco de pico com saturação e capacidade comercial em produção ainda dependem de ensaio prolongado em Windows.

## Compatibilidade RC.6 e Gate 6

O formato de mapa local da RC.6, os IDs, os nomes, a revisão, o pareamento e os registros anteriores permanecem válidos sob as respectivas permissões. Os relatórios RC.4, RC.5 e RC.6 continuam aceitos. A migração não copia um mapa local para o site nem presume que uma janela recém-autorizada exibe os canais anteriores. No Gate 6, o runtime operacional deve adotar a revisão confirmada usando a origem autorizada atual. Para um mapa local antigo, deve recuperar os IDs e a geometria e exigir verificação suficiente da origem ou reconfirmação quando ela for inconclusiva. Reutilizar o identificador comercial de câmera sozinho não comprova a identidade da captura.

Também ficam para o Gate 6 a gestão de múltiplas origens no editor web, a transição operacional automática para uma revisão publicada e a campanha Windows em cadência real. O laboratório comprova capacidade técnica no cenário medido. Em 64 câmeras, o p95 ficou na faixa do intervalo nominal de 500 ms e a resolução individual é baixa. Esses dados não estabelecem capacidade contínua em qualquer computador ou qualidade de reconhecimento de detalhes.

## Reprodução

```bash
node --import tsx --test test/*vip*mosaic*.test.ts test/agent-onvif-incomplete-dvr-channels.test.ts test/pdv-legal-live-sync.test.ts test/vip-assisted-sales.test.ts
node --import tsx tools/vip-mosaic-simulator/validate-flow.ts 64
MONITORIA_VIP_GATE5_CAMERAS=64 MONITORIA_VIP_GATE5_HOMOLOGATION=1 bash scripts/validate-vip-mosaic-gate2.sh
MONITORIA_VIP_GATE5_CAMERAS=64 MONITORIA_VIP_GATE5_SPLIT=1 bash scripts/validate-vip-mosaic-gate2.sh
MONITORIA_VIP_GATE5_CAMERAS=64 MONITORIA_VIP_GATE5_HOMOLOGATION=1 MONITORIA_VIP_GATE5_DENSE=1 bash scripts/validate-vip-mosaic-gate2.sh
```

A única migração deste gate é `20261204100000_vip_mosaic_managed_capacity.sql`. Os comandos do laboratório usam banco, transporte e mídia isolados. Custos reais de IA, operação em DVR físico, WGC, GPU e coexistência no Windows não fazem parte das medições acima.
