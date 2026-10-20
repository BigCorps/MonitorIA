# Agent Android privado — evidências de implementação

Data: 20/10/2026. Branch `feature/android-private-agent-sk210`, PR#88. Base main `716da00d087defe207958abc0a13a7a1990f85ac`, preparação `7d7cb2196a9b5a04f597b707fb8653a3a39c2ade`. O SHA da implementação é o commit que contém este relatório; CI da PR deve ser consultada para esse SHA, sem confundir o merge commit sintético do GitHub.

## Gates

| Gate | Evidência | Estado |
|---|---|---|
| A — build/lint/unit/licenças | Gradle8.13/AGP8.13.2/Kotlin2.2, SDK36; debug+release unsigned+APK instrumentação compilados. Lint sem erros (17warnings: principalmente strings/layout/configuração de debug);16JUnitKotlin sem falhas;21dependências inventariadas/POMs/parents/NOTICE e lock. | Local aprovado, release ainda unsigned. |
| B — protocolo/autorização | Vetor RFC8032 assinado Node e Kotlin byte a byte, UTF8/query/hash/Ed25519.78regressões desktop+novos contratos;6testes Android incluindo HTTP com PostgREST/PGlite local;21testes PostgreSQL17.6 nativo, migration original integral e reaplicação. | Local aprovado com fixture sintético; não atesta SO/hardware nem paridade do schema real. |
| C — RTSP | Servidor loopback de teste com RTP/TCP H264 testsrc2, testes de quadros reais/evidência, stall17s, reconexão e independência de2câmeras. | Os3testesRTSP passaram no emuladorAPI33 no SHA86cb95d; reconferir o SHA final. Sem aprovação física. |
| D — fila | JUnit: ACK correlacionado, erro/200 sem ACK. Instrumentados: restart, checkpoint, duplicidade, concorrência, quotaSQLitecheia, retençãoheld, perda de resposta. | Unit local passou; parte instrumentada dependeCI. QuotaSQLite não representa todas as falhas possíveis do flash real. |
| E — Android | Testes: Keystore/AESGCM, backups/exportação, permissão/tipoFGS, início sem matrícula, FGS com transporte sintético de debug, tela apagada, pausa, permissão negada em processo separado, reboot real do emulador, reinstalação com mesmo certificado. | APK de testes compilado; sem `/dev/kvm` neste workspace, execução encaminhada para CI. Reinstalação debug não homologa upgrade release/firmware/MDM. |
| F — release assinada/download | Fluxo com chave persistente externa, fingerprint esperado, apksigner/aapt/SHA256. Não há segredo de assinatura configurado neste runtime. API GitHub retornou `private:false`; binários não são publicados. | **Bloqueado**, nenhum APK pronto para cliente/download privado fornecido. |
| G — SK210+PDV | Não há equipamento físico nesta sessão. | Pendente para piloto acompanhado apósA–F. Nenhum pedido de teste manual feito durante implementação. |

## Banco e concorrência

PostgreSQL17.6-alpine em container local `--network none`, nenhuma porta publicada; dados100%sintéticos. Fixture declara dependências `public/private/auth` mínimas e rolesanon/authenticated/service_role. Carrega a função canônica de pairing do arquivo20260828195500 e a migrationPoP20261018152120, sem editar ambas; aplica a migrationAndroid completa, sem patches externos. Não é clone de produção e não comprova todas as dependências/triggers/permissões do schema real.

21casos: versãoPG; pairing+chave atômicos; OFF; expiração; câmera/organização divergente; site/organização divergente;2ªcâmera sem aprovação; grants/RLS de anon e authenticated; resposta perdida idempotente; chave divergente; instalação desabilitada; binding imutável; preservação de desktop existente; código expirado; rollback de chave duplicada; repetição concorrente; corrida com pairing legado no mesmo código sem deadlock; timeout real do lock em aproximadamente3s com rollback; markerAndroid contra downgrade; nonce repetido; reaplicação sem perda.

Revisor independente identificou inicialmente ordem de locks agents→code incompatível com legado. Corrigida para code→agents e `lock_timeout` definido na função, não só no bloco de instalação. O teste concorrente segura o código numa transação legado antes de chamar Android, e comprova que não há40P01. O lock global curto continua sendo risco operacional explícito a medir no schema fiel antes da aplicação. Não há rede/IA dentro da transação.

## Compatibilidade e regressões

- `npm run check` aprovado; testes existentes `npm test`:1108aprovados,0falhas. O teste HTTP Android adicional também passou separadamente. Build web comNode22 e valoresCI fictícios aprovado, sem variáveis de produção.
- Native debug/release unsigned/instrumentação e16JUnit locais aprovados, sem usar a assinatura debug como definitiva.
- Windows/Linux `agent/**`, installers, packaging, TWA/PWA, suporte, onboarding, pagamentos, PesquisaIA e Avisos não foram modificados. Helpers de autenticação/configuração recebem branch restrita à identidade Android do servidor; registros desktop antigos continuam usando o contrato atual.
- Nenhum merge, deploy manual, migration remota, backfill, segredo, autorização de projeto ou flag foi alterado. Sem APK no Git, release pública ou site.
- Testes simulados/CI não são homologação de decodificador/thermal/Doze/MDM/PDV no SK210.

## Limitações e próximo checkpoint

1. Assinatura definitiva e canal de distribuição privado precisam ser provisionados por responsável autorizado. Há instruções precisas no READMEAndroid; não gerar chave efêmera nem anexar binário ao repositório que a API reporta público.
2. As primeiras execuções CI identificaram pacoteSDKobsoleto e reproduziram um crash real de promoção FGS quando não havia matrícula; corrigido promovendo imediatamente e encerrando sem captura. O teste de quotaSQLite foi ajustado para aplicar limite à conexão correta semWAL; reproduziu também rollback automático doSQLiteFULL, corrigido para que o cleanup não mascare a exceção original e a evidência anterior seja recuperável; o runner usa grep portátil. Acompanhar workflow nativo do SHA da PR; qualquer falha instrumentada mantém C–E pendentes. Logs são evidência, não apenas a existência do teste.
3. Antes de parear cliente: revisão operacional e autorização separadas para migration, flag AndroidOFF e política temporária de projeto/local/câmera; validar schema real sem dados de clientes. Reparo de chave não é remoto/bearer-only.
4. Piloto inicial é de keyframes/H264/LANIPv4,1câmera, semclipsMP4/ONVIF/câmerainterna. Agenda fora de horário significant_only não captura. Configuração offline tem lease10min; queda longa pausa cobertura, não gera indicador verde falso.
5. GateG medirá efeitos sobre o PDV, codecs/ABI reais e estabilidade prolongada; segunda câmera segue bloqueada. Política de limpeza de evidências retidas exige procedimento seguro antes de operação contínua.

Fontes oficiais verificadas: [Media3RTSP](https://developer.android.com/media/media3/exoplayer/rtsp), [FGSconnectedDevice](https://developer.android.com/develop/background-work/services/fgs/service-types#connected-device), [release/licençaAndroidX](https://github.com/androidx/media). Os dois PDFsGertec retornaram502 na consulta desta sessão; configuração de2GB/16GB é requisito conservador do proprietário, não medição de um equipamento disponível.
