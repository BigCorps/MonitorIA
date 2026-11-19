# Dreams Food — transferência VM → Android SK210 (18/11/2026)

**Estado:** NÃO AUTORIZADO PARA CUTOVER. Esta é uma lista de gates executáveis para homologação, não uma autorização de desligamento. Preparação em branch isolada; nenhuma ação deve impactar produção antes de todos os gates.

## Escopo e inventário conhecido (somente IDs, sem credenciais)
- Organização: Dreams Food — Ideal Life `551ce365-83ed-40b4-9b28-574e0adb228f`
- Site: Ideal Life `46846a70-9043-4a6f-917e-b75513e71c5c`
- Câmera existente: CAIXA - Ideal Life `0d161b00-3643-4908-a40b-e22f90f16c2e`; `stream_label=stream0`, `source_kind=live_camera`
- Agent Linux atual: Agent vmmonitoria `9a859110-d5bf-4df7-bb47-274392515592`, service `monitoria-agent.service`, diretório `/var/lib/monitoria`
- Serviço Emerson na mesma VM: `monitoria-agent-emerson.service`, `/var/lib/monitoria-emerson`. NÃO tocar nem no serviço nem em MediaMTX compartilhado durante a troca.
- PDV Legal: filial `37766`; terminais `FC77706E2048` e `8CFE728B0857` e duas zonas; vínculos `pdv_legal_camera_bindings` ainda `draft` na inspeção de 18/11.
- O fluxo atual da VM recebe câmera por RTMP/MediaMTX e gera MP4 PDV. O APK Android PRIVATE `0.2.0-private` / code2 requer RTSP H.264 em IPv4 da LAN privada (até 640×360, até 15 fps, hardware decode) e fornece keyframes e sequências temporais, **não MP4 de venda**.
- APK assinado/certificado preservado: https://github.com/BigCorps/MonitorIA-Downloads/releases/download/android-preview-0713c27d52e0-41110925489/MonitorIA-Android-Preview-0.2.0-private-0713c27d52e0.apk
- SHA256 do APK: `ab319049256b4e5b59562d00e83072ac70a08a164aa320fe9d9503d5fcbc0fde`. Não desinstalar se já houver identidade/fila local.
- Linha de base observada 18/11 às 14h28 BRT: VM e Dreams online; cerca de 34 GiB livres; 533 clipes fiscais ready; fila de eventos 0. Captura e conciliação já operacionais no Agent Linux. Conferir novamente antes do corte.

## Gates bloqueantes antes do pareamento
1. **Backend ainda não publicado:** PR #88 permanece draft e ~59 commits atrás da main na verificação de 18/11. Integrar seletivamente com a main atual, evitar sobrescrever onboarding, Windows, VM, Avisos ou PDV. Validar build/testes/preview e liberar deploy somente depois dos gates. Rotas privadas Android precisam responder com autenticação correta. Flags `MONITORIA_ANDROID_PRIVATE_AGENT_ENABLED` OFF por padrão até escopo e aprovação.
2. **Schema ainda não publicado:** `public.android_agent_project_authorizations` e `public.android_pdv_sequence_receipts` ausentes em produção. O projeto possui objetos temporais da integração Linux sob outra migration efetiva (`20261030182204`); NÃO rodar as oito migrations da PR cegamente nem aplicar `db push`. Comparar objetos/funções, migrar em clone fiel com plano de rollback, lock/timeout e backup restaurável.
3. **Bug de versão no pareamento:** a migration da PR originalmente exigia code1 (`0.1.0-private`) embora o backend enviasse code2 (`0.2.0-private`). Corrigido na branch Android em 18/11 e atualizado teste SQL para rejeitar code1; suite PostgreSQL deve ser executada antes da publicação. A mudança atualizou o SHA256 da migration de autorização para `4b4b3069cc248dc75fe398658584dded5380c25bd82f5617b902f460a49a6c88`.
4. **Conexão da câmera:** demonstrar no SK210 que existe RTSP H.264 acessível na MESMA LAN, em endereço RFC1918, com substream apropriado e codec de hardware. A alimentação RTMP→MediaMTX da VM, por si só, não satisfaz o contrato atual do APK. A câmera não deve ser substituída na organização; manter o mesmo camera_id para preservar histórico.
5. **Paridade comercial e mídia:** o APK atual **não envia MP4**. Não desligar o Agent Linux sem (a) ampliar Android para gerar vídeos PDV equivalentes, homologado; OU (b) aprovar explicitamente redução de funcionalidade, ou arquitetura híbrida comprovadamente sem duplicação. O pedido atual requer **não perder funcionalidade**, portanto este gate bloqueia o cutover integral.
6. **Autorizações estritas:** criar somente autorização para organization/site/camera_id de cima, `pdv_camera_id` igual à câmera, 1 câmera, prazo de piloto, terminal/zona fiscal autorizados; sem novos tenants/câmeras automáticos. A autorização Android de origem bloqueia pareamento se já houver Agent ativo no MESMO site. Precisa de protocolo de troca com janela e reversão, **não remover o Agent Linux nem seus dados**. Não reutilizar token/chave Linux no Android. As rotas Android devem usar identidade Ed25519 própria do dispositivo e checagem de PoP.
7. **Custos/retencão:** preservar orçamento pago OFF/ZERO até aprovação específica; evitar nova IA por quadro. Validar política de expiração local das sequências (24h) e a paridade da integração PDV Legal; não habilitar novos endpoints abertos.

## Pré-instalação via AnyDesk — sem interromper a VM
- Confirmar com a tela Diagnóstico do APK: Android 13+, ABI, decodificador H.264 por hardware, RAM/PSS, disco, política MDM, permissão de notificações, bateria sem restrição e acesso à LAN.
- Se houver APK code1 instalado, fazer upgrade code2 mantendo a mesma assinatura e dados; não desinstalar/downgradear.
- Pode instalar e abrir a interface antes da troca. **Não tentar parear ou iniciar monitoramento** enquanto backend e autorização ainda não estiverem completos; pode retornar 404/503/403.
- Credenciais da câmera e do AnyDesk permanecem no dispositivo/operador; não colocá-las no GitHub, logs ou chat.

## Cutover — somente após TODOS os gates
1. Registrar baseline imutável: contagem de vendas/clipes/imagens, última venda/vídeo ready, estado de ambos os Agents, câmera, captura, MediaMTX e fila. Exportar IDs/configurações, guardar rollback de agente e vínculo. Confirmar backup Supabase testado.
2. Agendar janela de baixa movimentação, confirmar operador com AnyDesk conectado, substream RTSP validado no SK210, código temporário de pareamento emitido pelo painel, e mecanismo de autorizar novamente a VM sem apagar histórico.
3. **Parar apenas** `monitoria-agent.service` no host; NÃO parar `monitoria-agent-emerson.service`, MediaMTX, Supabase ou Vercel. Confirmar que a fila de eventos da Dreams estava zero, que últimos MP4/vendas ready foram recebidos e que a unidade principal realmente parou.
4. Transicionar vínculo de Agent Linux para estado que permita o Android pela autorização backend, com mudança transacional e rollback de status/mapeamentos. O RPC da branch exige que não exista outro Agent com `status <> 'disabled'` no mesmo site. Não excluir o Agent antigo, câmera, site, credenciais fiscais, imagens ou vendas.
5. Parear Android **na mesma organização/site/câmera** com identidade independente; atualizar a lista de câmeras autorizadas; cadastrar o RTSP privado diretamente no aparelho; iniciar serviço Android com permissão de notificação.
6. Provar heartbeat Android, quadros efetivos, eventos novos com imagens, sequências temporais, recibos do backend, conciliação para os **dois terminais** com cada zona e comprovantes/vídeos equivalentes (gate de paridade). Confirmar custo de IA sem duplicação e sem alegações de cobertura certificada não homologada.
7. Confirmar que a câmera do Emerson segue online. Observar pelo menos um ciclo real de venda e vídeo completo no dashboard. Não usar status online isoladamente para aprovação.

## Rollback imediato se qualquer gate falhar
1. Parar/pausar somente a captura Android e preservar fila/identidade local. Retirar autorização ou desativar gate Android para evitar duplicação. Não desinstalar APK nem fazer downgrade code1.
2. Restaurar status/vínculo do **mesmo** Agent Linux (sem recriar câmera/organização), iniciar apenas `monitoria-agent.service`, preservar diretório `/var/lib/monitoria` e confirmar 1/1 câmera.
3. Verificar eventos, fotos, clipes/vendas no dashboard e captura de um novo vídeo PDV; Emerson intacto. Registrar IDs de qualquer lacuna do intervalo de troca.
4. Nunca limpar Storage, histórico, backups, vínculo fiscal ou fila local pendente como parte do rollback.

**Decisão de 18/11:** instalar APK e realizar diagnóstico no SK210 é possível sem downtime. Ainda não há base técnica validada para desligar a VM e manter vídeos de venda, devido à ausência de publicação Android e MP4, à divergência de schema/versão e à necessidade de RTSP local. A PR deve passar por gates integrados antes da janela.
