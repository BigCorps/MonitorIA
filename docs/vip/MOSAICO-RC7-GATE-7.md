# RC.7 Gate 7 · Preparação do piloto Windows

Base `8ffb881f06984187e3ec344f07165522e0ca3624`. A branch incorpora a `main` `80180ab774a7e96427f4cd700bb8114a33d00a5e`. A autorização para promover o backend e gerar o instalador interno é um passo posterior.

## Contratos e compatibilidade

O heartbeat e o envio temporário da primeira imagem usam o transporte assinado da instalação, antes do mapa e da autorização operacional. O site confere a sessão da organização para disponibilizar a prévia e publicar uma revisão. O Agent verifica a origem, aplica a revisão e envia o recibo. A operação depende de autorização administrativa ou comercial, revisão aplicada e captura válida. A fila de evidências fica no computador e o backend valida e deduplica as entregas. O site só exibe monitoramento após uma confirmação operacional recente.

O editor web e o Agent usam o mesmo módulo de geometria e detecção de quadros. Os imports usados pelo Next foram consolidados para evitar que o Turbopack tente abrir arquivos JavaScript de uma saída do Agent ausente no build web.

Na atualização da RC.6, use a mesma conta Windows e preserve os dados locais. A RC.7 oferece o mapa legado se o grupo, os IDs, a ordem e a geometria forem compatíveis e ainda não houver mapa web mais recente. A conferência da origem é explícita, pois a RC.6 não registra prova durável da janela. Os vínculos e o histórico são preservados. O Windows pode exigir nova seleção ou autorização da janela. A operação autônoma cobre uma janela por instalação.

## Migrations e recuperação

| Ordem | Migration | Escopo |
| --- | --- | --- |
| 1 | `20261203195400_vip_mosaic_setup_transport.sql` | Heartbeat, primeira imagem, pedido de prévia e diagnósticos |
| 2 | `20261203202000_vip_mosaic_rc7_onboarding.sql` | Onboarding persistente |
| 3 | `20261203210000_vip_mosaic_remote_setup_maps.sql` | Revisões de mapa e recibos de aplicação |
| 4 | `20261204100000_vip_mosaic_managed_capacity.sql` | Capacidade e autorização por instalação |
| 5 | `20261204110000_vip_mosaic_autonomous_operation.sql` | Ativação pelo site, adoção da RC.6, incidentes e recuperação |

A consulta somente leitura encontrou as cinco migrations pendentes e conferiu os objetos compartilhados de produção. O diagnóstico de grupos antigo está registrado como `20261130173613` na produção e `20261130120300` no Git. Conciliar esses identificadores com os objetos e o histórico antes da promoção. Aplicar apenas as cinco migrations aprovadas, na ordem acima. O laboratório usa PostgreSQL e PostgREST com fixtures de schema e dados sintéticos.

1. Após autorização, usar uma janela com pouca atividade e aplicar a cadeia na ordem indicada. Os dois passos que alteram superfícies compartilhadas limitam a espera por locks. Em caso de timeout, conferir o último passo confirmado e só então retomar. As quatro restrições adicionadas com `NOT VALID` já protegem escritas novas e alteradas. Validar as linhas históricas à parte com `supabase/verify/validate_vip_mosaic_rc7_constraints.sql` em autocommit, uma instrução por transação.
2. Executar `supabase/verify/verify_vip_mosaic_rc7.sql`. Testar as RPCs via PostgREST com a role de serviço e manter o acesso direto fechado ao navegador. Depois promover o backend. A rota de configuração usada pela RC.6 passa a consultar `read_vip_mosaic_managed_policy` e precisa dessa RPC disponível antes do deploy web.
3. Limitar `MONITORIA_VIP_MOSAIC_RC7_ONBOARDING_ORGANIZATION_IDS` à organização aprovada. Em `/dashboard/admin/vip-mosaic`, selecionar a instalação existente e conferir capacidade, duração, orçamento, validade da autorização e pausa. Manter a homologação sem início até a solicitação explícita no site. A instalação e o pareamento não iniciam a contagem.
4. Habilitar `MONITORIA_VIP_MOSAIC_HEALTH_ENABLED` após conferir a cadência do cron. A rotina legada suprime os avisos genéricos de instalações gerenciadas somente após um ciclo do novo avaliador. Sem ciclo concluído nos últimos três minutos, os avisos legados voltam a cobrir a instalação.

Para reverter, pausar o piloto, retirar a organização da lista da RC.7, desligar o novo avaliador se for a causa e restaurar o deploy anterior se necessário. Preservar as tabelas, o histórico e os controles compartilhados de pareamento e evidências que atendem a RC.6. Não aplicar rollback destrutivo a dados do cliente.

## Desempenho, qualidade e avisos

O Gate 6 mediu p95 de 787 ms em 64 câmeras Full HD. Nesta campanha curta em Linux, oito quadros foram submetidos à cadência de 500 ms, sem descarte ou atraso de início superior a 100 ms. Houve 16 acontecimentos, 48 fotos e 16 MP4. O recorte de referência manteve 240 × 134 pixels. O p95 de processamento foi de 212 ms, excluindo captura CDP e a medição independente do comparador fixo. O RSS de pico de 1.110 MiB e a CPU acumulada de 14,23 s incluem o harness com PGlite e excluem os subprocessos. As metodologias diferem entre os dois gates. O ensaio preservou o raster e usou IA simulada.

| Fase | p95 em 64 câmeras Full HD |
| --- | ---: |
| Captura Chromium CDP | 49 ms |
| Preparação do frame no simulador | 70 ms |
| Pipe do simulador | 57 ms |
| Recibo de identidade e verificação de hash | 44 ms |
| Comparador fixo, medição independente | 13 ms |
| JPEG do mosaico | 67 ms |
| Redução de luminância | 26 ms |
| Detecção de movimento | 29 ms |
| Temporários e escrita do segmento | 3 ms |
| Codificação do segmento completo | 335 ms (1 segmento) |
| Recorte e codificação do clipe | 136 ms |
| Recorte de foto | 19 ms |
| Escrita da evidência | 2 ms |
| Requisições de análise e evidência no laboratório | 320 ms |

Os percentis das fases não se somam. No modo fixo, o Agent deixa de calcular um SHA-256 que não era consumido. A verificação de hash permanece no modo com recibo de origem. Os diagnósticos exibem amostras e p95 por etapa com memória limitada. No Windows, usar `scripts/measure-vip-mosaic-rc7.ps1` para CPU, GPU quando disponível, memória e espaço livre. Associar ao diagnóstico de GPU, WARP, idade dos quadros, descartes e fila. Medir WGC separadamente do simulador e usar WPR/GPU para detalhar a latência nativa quando necessário.

Os testes de Avisos cobrem o registro de indisponibilidade e a retomada sem envio real. A recuperação usa a regra da instalação e o opt-in de push. Os gateways de WhatsApp e SMS mantêm seu contrato atual. Duas asserções antigas sobre o catálogo foram ajustadas para distinguir retomada do catálogo do gateway. As três falhas remanescentes de UI se reproduzem no commit-base. Duas exigem uma condição textual antiga, sem a exceção Protect. Uma exige a condição literal de ocultação do cadastro de telefone. Essas checagens não simulam comportamento de navegador e as superfícies respectivas ficaram sem alteração.

## Compilação e teste Windows após aprovação

O [fluxo privado direto](MOSAICO-WINDOWS-DISTRIBUICAO.md) é a referência para as próximas gerações. O fluxo cifrado abaixo documenta a preparação original do Gate 7.

O workflow manual do Downloads deve fixar o SHA privado. Ele reutiliza o checkout com token de leitura, as dependências verificadas e a transferência da RC.6. Usar o certificado público DER do operador e confirmar seu SHA-256. O artefato cifrado contém somente o EXE não assinado e o manifesto. `scripts/receive-vip-rc7-homologation.ps1` confere SHA-256 do CMS, SHAs da fonte e do workflow, ID da execução e integridade e estado da assinatura do EXE. Pode-se extrair em outra unidade. O instalador confere espaço antes de interromper processos do VIP Mosaico.

| Fase | Critério a confirmar em Windows |
| --- | --- |
| A. Instalação e comunicação | Atualizar a RC.6 com a mesma conta. Conferir pareamento, janela autorizada, bandeja, heartbeat, primeira imagem e diagnóstico. |
| B. Onboarding | Conferir o mapa legado. Desenhar, mover e usar as oito alças. Conferir recortes e nomes, sincronizar a revisão e iniciar exclusivamente no site. |
| C. Acontecimentos | Produzir movimento conhecido. Confirmar a câmera, três fotos, MP4 reproduzível e interpretação. Autorizar o orçamento antes da análise real. |
| D. Segundo plano | Testar separadamente primeiro plano, sobreposição, troca de aplicativo em um monitor, troca de aba, minimização, monitor desligado, bloqueio e suspensão. Conferir diagnóstico, aviso e retomada da fonte autorizada. |
| E. Recuperação | Cortar internet, encerrar o app, reiniciar, remover sinal individual, editar mapa e simular perda de recibo. Conferir fila, IDs preservados e ausência de duplicidade. |
| F. Escala | Aumentar a capacidade no admin sem reinstalação. Inspecionar carga, cadência e qualidade dos recortes para o número de câmeras disponível. |
| G. Ensaio prolongado | Medir CPU, GPU, memória, disco, temperatura quando disponível, fila, latência, descartes, disponibilidade, recuperação, qualidade e custo. |

Minimização, bloqueio de sessão e troca de aba dependem do Windows e do VMS. A capacidade comercial com 64 câmeras e a operação prolongada dependem do teste real. Múltiplas janelas por instalação ficam para evolução posterior.
