# Retomada do MonitorIA VIP Mosaico

## Base e limites de trabalho

Use a branch `feature/vip-agent-mosaic-1.0.0` do repositório privado BigCorps/MonitorIA. Sua base assinada é `46c9d2ff4b67ba30123aa839426c03ad89a096ed`. A `main` já recebeu a integração web da Standard em `5832d6e941112f3c194c4f1d5c418c279ea7a645`. Antes de abrir uma PR de integração da Beta, compare a branch com a `main` atual e transporte somente os commits do Mosaico se isso evitar reaplicar a campanha de assinatura ou as mudanças da Standard.

Mantenha a publicação condicionada à homologação da Standard e da Beta. Merge, migração remota, ativação de flags, pilotos em cliente e publicação exigem as aprovações do projeto.

## Próxima entrega — 1.0.0-rc.1

A próxima distribuição será `MonitorIA-VIP-Setup.exe` em Draft próprio. A base de captura é
`e447eaeddc642192fedaed5900fe5f2a944c1e0c`. Preserve o Draft da beta.1 e mantenha a campanha
de prévias como referência histórica. A compilação privada da prévia foi bloqueada por cobrança
e o workflow público existente produz apenas o ZIP de prévia. Ambos permanecem fora da próxima
campanha.

### Modos de captura da RC.1

- **Identidade verificada.** Mantém a prova independente por câmera e por quadro. A prova
  vincula os pixels, a sequência, o horário e a revisão confirmada. O adaptador pode fornecer
  a prova quando a origem do monitoramento disponibilizar um identificador confiável.
- **Mosaico fixo autorizado.** O servidor precisa autorizar explicitamente o ID da instalação
  pareada em `MONITORIA_VIP_MOSAIC_FIXED_PILOT_AGENT_IDS` e o cliente precisa conferir os
  vínculos no editor, fixar o layout e desabilitar a alternância automática. O editor vincula
  a confirmação a uma imagem obtida pelo capturador na sessão atual. Geometria, referências
  visuais e OCR local fornecem sinais de continuidade. Quadros indistinguíveis ou incongruentes
  ficam suspensos até nova confirmação. Trocas de página reconhecidas, alterações de dimensões
  e telas administrativas detectadas exigem reconfirmação. Ambientes semelhantes, transições
  sutis e telas sem texto reconhecível podem impedir uma atribuição segura ou exigir confirmação
  adicional. A continuidade visual não comprova a identidade da fonte. Use somente com
  aprovação explícita do proprietário e do cliente piloto.
- **Revogação.** A confirmação de sequência usa um canal independente da imagem. O capturador
  invalida as sequências anteriores ao reset, confirma antes de processar o quadro e confirma
  novamente antes de aceitar a imagem e entregar o segmento. A perda do processo ou do
  controle revoga a sessão. O backend continua verificando os direitos no processamento.
  Acesso interativo ao Windows ainda é necessário para validar WTS, D3D e a ordem real dos pipes.

### Campanha única do instalador

A campanha `release-vip-mosaic-windows-rc1.yml` usa `windows-latest` no MonitorIA
privado e as mesmas credenciais de assinatura da Standard 1.0.8. A preparação busca
Node 22 via setup-node, o FFmpeg LGPL fixado de `agent-deps-v1`, o instalador Tesseract
5.4 fixado por SHA-256 e os modelos `por` e `eng` fixados individualmente. Usa o SDK e
MSVC disponíveis na imagem e instala Inno Setup 6.4.3 se necessário. O Setup fixa a
origem HTTPS `https://vip.monitoria.cam`. A instalação preserva o vínculo, o cofre
local e a revisão durante a mudança de direitos.

O despacho precisa estar registrado na branch padrão por uma alteração somente do
workflow, aprovada separadamente. Na sessão GitHub autorizada:

```powershell
$sha = (git ls-remote https://github.com/BigCorps/MonitorIA.git refs/heads/feature/vip-agent-mosaic-1.0.0).Split()[0]
gh workflow run release-vip-mosaic-windows-rc1.yml --repo BigCorps/MonitorIA --ref feature/vip-agent-mosaic-1.0.0 -f approved_sha=$sha -f preflight_only=true
# Após confirmar o preflight, executar a campanha única
gh workflow run release-vip-mosaic-windows-rc1.yml --repo BigCorps/MonitorIA --ref feature/vip-agent-mosaic-1.0.0 -f approved_sha=$sha -f preflight_only=false
```

Se o GitHub impedir o job privado por faturamento, regularize a capacidade do Actions
privado antes da assinatura. O runner público do Downloads pode validar compilação
sem assinatura, como na beta.1. Ele não resolve a indisponibilidade do assinador
privado. Um runner GitHub-hosted é descartável. Se o envio falhar, inspecione o Draft
residual e os digests antes de autorizar recuperação ou outro build.

### Aprovação de produção

1. Integre somente as alterações VIP sobre a `main` atual. Um merge da branch inteira
   traz conflitos no Standard e nos workflows compartilhados. As sete migrations VIP
   têm versões próprias. Revise e exercite em banco descartável com a cadeia atual
   antes de aprovar seu rollout.
2. Publique as rotas VIP e mantenha as flags de pareamento, evidências, publicação e
   administração desligadas até a liberação. Autorize um projeto e um local dedicado,
   com orçamento e janela de teste. Emita código único para a instalação. A autorização
   SQL limita organização, projeto, local, instalação, revisão e câmeras. Para modo fixo,
   inclua exclusivamente o ID confirmado em `MONITORIA_VIP_MOSAIC_FIXED_PILOT_AGENT_IDS`.
3. Confirme o provisionamento comercial de sete dias e uma renovação do direito do
   mesmo projeto e câmeras após a contratação. O contrato técnico já aceita a transição
   de direitos de teste para contrato sem novo pareamento. O checkout e o cron de
   expiração devem ser homologados para o piloto antes de cobrar ou ativar preços.

O editor local permite até três grupos por aplicativo, com até 24 quadros por janela e
até 64 câmeras autorizadas no backend. Use **Abrir configuração de outro grupo**. Cada
grupo conserva autorização e captura independentes. As provas com 64 câmeras em três
grupos são do simulador. A capacidade simultânea ainda precisa ser medida em Windows.

A validação interativa exige uma sessão Windows desbloqueada. Instale o Setup assinado,
abra a MonitorIA VIP, abra uma janela do simulador, pareie com o backend de laboratório
e confirme os quadros no editor. Exercite troca de página, bloqueio da sessão com
evidência em trânsito e parada manual. Verifique os acontecimentos, fotos, clipes, períodos,
avisos, Pesquisa IA e transição de teste para contrato no mesmo ID de instalação. O teste
de análise real, envio de avisos e contratação deve usar apenas configurações explicitamente
autorizadas. Desinstale pelo menu Windows para o rollback inicial. O diretório da
instalação e os dados em `%LOCALAPPDATA%\MonitorIA-VIP\Mosaico` são separados do Standard.

### Validações em desenvolvimento

- O cliente VIP assina o pareamento e as revisões dos grupos com Ed25519. A identidade é
  persistida antes da primeira chamada e vinculada à origem do backend. O editor local
  Windows usa o DPAPI do usuário em `%LOCALAPPDATA%\MonitorIA-VIP\Mosaico`. O fluxo HTTP foi
  exercitado em banco descartável com cofre de teste. A sessão Windows precisa verificar DPAPI
  e persistência em NTFS. A implementação atual chama o Windows PowerShell e depende de que a
  política do computador permita carregar `System.Security`.
- O painel de operadores emite um código de uso único para local dedicado com piloto autorizado.
  A emissão guarda apenas o hash. As flags de administração e pareamento precisam estar ativas
  no ambiente autorizado. O RPC verifica as autorizações novamente no momento do resgate.
- O editor aberto pelo servidor local aceita OCR Tesseract quando o processo recebe
  `MONITORIA_VIP_OCR_EXECUTABLE` e, opcionalmente, `MONITORIA_VIP_OCR_LANGUAGE`. Cada requisição
  contém só a faixa de texto de um quadro e exige a chave efêmera da sessão. Nomes já digitados são preservados. O texto sugerido
  serve para nomeação. A atribuição de acontecimentos depende do identificador da origem.
- O editor carrega por PoP as câmeras autorizadas e as revisões dos grupos. Ele exige
  associação explícita dos quadros, grava a revisão local antes de confirmar no servidor e
  reabre o mapa apenas se a revisão ainda estiver ativa e as câmeras estiverem autorizadas.
  A troca da imagem invalida as associações em edição. O mapa salva geometria e nomes,
  sem declarar identidade de origem.
- A integração de prévia passa a imagem da janela consentida ao editor pelo pipe local
  quando `MONITORIA_VIP_CAPTURE_EXECUTABLE` indica o capturador Windows. O navegador precisa
  da chave de sessão. A prévia é mantida em memória, com limite de tamanho e reset de geração.
  A campanha Windows ainda precisa verificar MSVC, WGC, bloqueio de sessão, desconexão do
  processo e o fluxo do botão **Usar imagem da janela**. A prévia não arma monitoramento.
  O protocolo MVP3 acrescenta sequência e horário da captura a cada quadro proveniente do WGC.
  O receptor de monitoramento só admite uma geração consentida e exige uma prova independente
  que vincule os bytes do quadro, o mapa ativo e a origem de cada câmera no modo verificado.
  A validação de consentimento usa a sequência autorizada pelo capturador no canal de controle.
  A imagem de referência só é elegível quando estava recente ao abrir a prévia. O monitor
  compara os quadros seguintes com essa referência e suspende os que mudarem.
  Sem prova de origem, o modo fixo depende da dupla confirmação descrita acima.
- O caminho compartilhado de monitoramento usa os mesmos quadros para verificar a identidade,
  medir movimento e produzir evidências. A codificação tem um worker e uma espera por janela.
  O excesso de segmentos brutos é contabilizado e o fechamento revoga a entrega em andamento.
  O simulador exercita esse código com fontes identificadas pelo próprio simulador.
- O simulador exercita o mesmo vínculo no banco após expirar o teste e liberar os direitos de
  contrato. Isso demonstra a continuidade do identificador e da configuração dos grupos.
  O checkout comercial e o provisionamento dos direitos seguem fora desse teste.

### Análise agrupada e fila local

O simulador agrupa os acontecimentos validados e grava um manifesto local imutável de cada lote.
O manifesto aponta aos JPEGs individuais já presentes na fila e confere seus hashes ao reabrir.
O envio usa a prova da instalação e preserva o mesmo ID e conteúdo nas retentativas. O backend
confere a revisão, os vínculos e o intervalo de cada acontecimento, e reserva uma única chamada
por lote. Repetir a entrega ou reeditar o lote com os mesmos IDs de acontecimentos não gera
outra chamada. Se os direitos forem revogados durante a análise, o backend preserva o recibo
da chamada já ocorrida e descarta o resultado.

O retorno `analyzed` confirma somente a análise. Fotos e clipes permanecem na fila até
`delivered`, emitido após a publicação idempotente do acontecimento. Para análise sem mudança
relevante, o retorno `delivered` inclui `eventId: null` e não abre upload. `deferred` permite tentar novamente
com o mesmo manifesto. `awaiting_result` representa uma reserva em andamento. `needs_review`
indica reserva antiga sem resultado ou recibo existente sem análise registrada, para revisão
no painel interno. Essas situações preservam o lote e não repetem a chamada.

Em homologação autorizada, a rota depende de `MONITORIA_VIP_MOSAIC_PAIRING_ENABLED=true`,
`MONITORIA_VIP_MOSAIC_EVIDENCE_ENABLED=true` e do valor positivo aprovado para
`MONITORIA_VIP_MOSAIC_CALL_RESERVE_MICRO_USD`. Use credenciais de laboratório com teto próprio.
A reserva controla o orçamento interno, enquanto o limite de faturamento depende do provedor.
A rota não guarda JPEGs no banco. O cron de retenção remove o conteúdo dos resultados intermediários
depois de 24 horas, preservando recibos e chaves de idempotência. A limpeza continua quando a entrada de evidências é pausada.

### Publicação de evidências

A rota de publicação usa `MONITORIA_VIP_MOSAIC_PUBLICATION_ENABLED=true` junto ao pareamento.
Para um acontecimento relevante, usa as fotos com SHA-256 e horário registrados na análise.
O clipe usa a faixa temporal do acontecimento e a política Detalhado vigente. O Agent envia
as mídias diretamente aos buckets privados mediante URLs de upload de uso limitado.
A conferência lê os objetos, compara tamanho e SHA-256, decodifica o JPEG e verifica se o MP4
tem uma faixa de vídeo e duração compatível. A validação de reprodução permanece com o
renderizador e com a sessão Windows. Um arquivo corrompido recebe um caminho novo em até
três tentativas por acontecimento. A fila continua pendente até que a publicação seja confirmada.

A transação vincula as mídias ao acontecimento pelo finalizador já usado no produto, aplica
a política do plano e mantém somente o recibo agrupado. O upload pendente é privado e tem
prazo próprio para cobrir a validade da URL emitida. A vinculação ao teste e a retenção do plano
são aplicadas no commit. O resultado intermediário precisa ser publicado em até 24 horas.
A homologação ainda precisa confirmar o comportamento dos períodos e avisos no backend isolado,
além da leitura dos objetos no Supabase Storage real.

### Períodos operacionais e avisos

A publicação grava a pendência operacional na mesma transação do acontecimento. Após a
confirmação, o backend aplica os efeitos de memória curta permitidos para a câmera. Cada
rotina que altera observações compartilha a transação com seu marcador de execução. Perder a
resposta, expirar a reserva de trabalho ou repetir a publicação preserva a contagem original.
A fila respeita a ordem dos acontecimentos pendentes da mesma câmera, limita a simultaneidade
e revalida os direitos do piloto antes de aplicar cada efeito.

A publicação agenda a primeira execução. O cron existente de operações recupera pendências
após concluir o trabalho comum. Os períodos e avisos usam as rotinas existentes, incluindo
as autorizações e limites próprios de cada canal. O fluxo do Mosaico não envia avisos diretamente
nem faz chamadas adicionais de IA para essa etapa. A sessão de homologação precisa verificar
um período real e um aviso permitido com transporte de teste.

### Campanha única da RC.1

| Etapa | Evidência exigida |
| --- | --- |
| Build da revisão aprovada | Compilar captura, aplicativo, dependências e Setup no Windows. Registrar SHA, arquitetura e versão das ferramentas. |
| Instalação e isolamento | Instalar em perfil Windows comum com o Standard ativo. Confirmar AppId, pasta de dados, cofre, fila, desinstalação e atualização independentes. |
| Captura e identidade | Usar simulador de 12, 24 e 64 câmeras. Testar segundo plano, janela estática, DPI, mudança de dimensão, suspensão, bloqueio, troca de quadros e retomada. Confirmar que os quadros incertos deixam de produzir evidências. |
| Onboarding | Parear pela interface, confirmar nomes com e sem OCR e corrigir um quadro no editor. Reiniciar a sessão e verificar os vínculos. |
| Backend de laboratório | Fazer uma operação completa com o cliente Windows. Conferir autorização, deduplicação dos acontecimentos, períodos, fotos e clipes, retenção, avisos e tentativas após falha. Medir as chamadas reais de IA com credenciais de laboratório e o teto autorizado. |
| Contratação | Exercitar a transição de teste para contrato usando a mesma instalação e configuração. Conferir os direitos durante o intervalo sem cobertura. |
| Assinatura e entrega | Assinar aplicativo, Setup e desinstalador no ambiente privado autorizado. Verificar Authenticode, timestamp, SHA-256 e manifesto. Publicar os arquivos somente em Draft específico para a RC.1 com acesso de colaborador. |

É necessário ligar o produtor nativo ao fluxo contínuo com identificação confiável
de cada fonte e integrar o launcher do aplicativo ao instalador. O fluxo local valida a entrega real de JPEG e MP4 para um Storage simulado e a publicação no
contrato de acontecimentos. A ativação no ambiente de homologação e a verificação ponta a ponta dos avisos e
períodos operacionais seguem pendentes. A sessão de
homologação deve usar o Setup da RC.1 após essas integrações e aproveitar o simulador para todos
os cenários que dispensam um VMS físico.

## O que já está na branch

- `tools/vip-mosaic-simulator/` fornece janelas sintéticas, presets, cenários e benchmark local de 64 quadros.
- `agent/src/vip-mosaic/` valida geometria e identidade atual de fonte, calcula movimento por câmera e extrai MP4 e JPEG individuais de uma gravação verificada.
- `agent/native/vip-mosaic/capture-preview.cpp` e `scripts/build-vip-mosaic-preview.ps1` preparam uma prévia escolhida e autorizada na sessão gráfica Windows. Ela mantém a imagem em memória e requer compilação e teste nativos.
- `agent/src/vip-mosaic/recording-buffer.ts` mantém segmentos locais completos, com limites de bytes, idade e quantidade. O renderizador mantém o segmento durante o recorte e recebe somente intervalos de câmeras cuja identidade foi verificada.
- `src/vision/vip-mosaic.ts` monta lotes, reserva uma chamada via adaptador, valida slots e separa recibo de rateio. `vip-mosaic-provider.ts` implementa o transporte OpenAI e DeepInfra, usando o modelo de visão VIP configurado. O teste usa respostas HTTP simuladas. O worker ainda precisa ligar o carregador de evidências, a reserva e a persistência ao backend.
- A migração `20261125193000_vip_mosaic_pilot.sql` e a página interna de Mosaico preparam configuração e orçamento do piloto. A migração foi exercitada em banco descartável.

## Validação integrada com o simulador

Com as dependências Node instaladas, Chromium e FFmpeg/FFprobe disponíveis no PATH, execute na raiz:

```powershell
foreach ($cameras in 12, 24, 64) {
  node --import tsx tools/vip-mosaic-simulator/validate-flow.ts $cameras
  if ($LASTEXITCODE -ne 0) { throw "Falha com $cameras câmeras" }
}
```

Use `MONITORIA_VIP_CHROMIUM` para apontar ao executável do navegador se necessário. O teste usa a página real do simulador, recortes de vídeo reais, a fila persistente em diretório descartável e as funções de reserva e recibo da migration do piloto em PGlite. Trocar a origem dos dois primeiros canais mantém a resolução e bloqueia a atribuição até nova confirmação. A execução local também valida o pareamento assinado em um local VIP dedicado, com uma instalação Standard ativa em outro local. As câmeras e direitos são semeados no banco de teste. O mesmo contrato de cadastro de grupos da API valida o lote assinado, impede replay e rejeita revisões antigas ou câmeras fora do local. A execução comum envia os lotes assinados por HTTP ao backend descartável, usa respostas fixas no provedor e confirma as mídias num Storage simulado. A fila só conclui após o recibo de publicação.

A opção `--paid-calls N` usa as credenciais do ambiente de laboratório, seleciona o provedor pela política VIP e faz no máximo N chamadas naquela execução. Use 1 para 12 ou 24 câmeras e 3 para 64. Use credencial de projeto de teste com limite próprio. A reserva local por chamada serve para testar orçamentação no banco e não impõe um teto de faturamento ao provedor. A saída distingue tokens informados, custo estimado e cobrança real desconhecida. O diretório de recibos informado pelo script permanece após a execução. A avaliação contém apenas uma cena sintética positiva e não serve como medição de precisão geral.

O teste passa os pixels do simulador pelo protocolo MVP3 e fornece, fora do pipe, a prova de origem do próprio simulador. Valida a rejeição de quadros alterados e a suspensão dos canais trocados. A API Windows Graphics Capture, a integração com o VMS, o dashboard em ambiente autorizado, a retenção e as notificações requerem a homologação consolidada.

## Referência histórica da beta e contratos de integração

1. **Histórico de empacotamento da prévia.** O GitHub recusou iniciar o [Gate 4 privado](https://github.com/BigCorps/MonitorIA/actions/runs/45692005772) por cobrança. Use exclusivamente o workflow manual `build-monitoria-vip-mosaic-beta.yml` em BigCorps/MonitorIA-Downloads, na branch revisada abaixo com a conta `BigCorps`, ou na `main` pública após a correção ser integrada. O workflow compila a revisão privada fixada e prepara um ZIP interno identificado como prévia sem assinatura em Draft, com o simulador offline e o SHA-256. A hospedagem em Draft exige acesso de colaborador. O ZIP permite testar sem instalador, SDK ou compilador.

   ```powershell
   gh workflow run build-monitoria-vip-mosaic-beta.yml --repo BigCorps/MonitorIA-Downloads --ref codex/vip-mosaic-unsigned-homologation
   ```

   No Windows, extraia o ZIP, abra o simulador HTML e abra a prévia depois de verificar o SHA-256 do ZIP contra o manifesto. Selecione a janela, autorize a captura e use **Salvar imagem para editar**. Abra o BMP no editor do simulador. A imagem inteira fica em `%LOCALAPPDATA%\MonitorIA-VIP\Homologacao`. Apague o BMP depois de verificar a captura. Teste consentimento, imagem real, janela encoberta, minimização, redimensionamento, troca de janela, bloqueio, desconexão e logout. Registre a versão do Windows. A prévia não inicia Monitoramento ou integração com o dashboard.

   Após a homologação interna, o workflow privado exclusivo `release-vip-mosaic-signed-preview.yml` recompila o mesmo SHA revisado, usa o eSigner e a chave de manifesto já configurados em MonitorIA e usa `MONITORIA_DOWNLOADS_PUBLISH_TOKEN` para enviar somente o Draft assinado ao Downloads. O Draft assinado tem uma tag diferente da prévia sem assinatura.

   O workflow de assinatura permanece na branch VIP. O GitHub só disponibiliza o despacho por `workflow_dispatch` depois que a definição estiver presente na branch padrão do repositório privado. O registro desse workflow exige aprovação específica. O runner padrão de assinatura exige Windows x64 dedicado, com os rótulos `self-hosted`, `Windows`, `X64` e `monitoria-vip-signing`, PowerShell 7, Git Bash, GitHub CLI, OpenSSL com Ed25519, jq, curl e os requisitos de compilação Windows da prévia. Use uma instância efêmera e dedicada. Restrinja o grupo de runners ao repositório privado e a esse workflow. O rótulo seleciona a máquina, mas não limita quais workflows podem usar o grupo. A opção `github-hosted` usa `windows-latest` com o repositório privado quando a cobrança estiver normalizada.

   Somente após o registro aprovado e a validação interativa, confirme que a ponta da branch VIP contém a revisão aprovada dos controles de assinatura. O proprietário pode então despachar:

   ```powershell
   gh workflow run release-vip-mosaic-signed-preview.yml --repo BigCorps/MonitorIA --ref feature/vip-agent-mosaic-1.0.0 -f homologacao_concluida=true -f runner=self-hosted
   ```

2. **Integrar consentimento e captura ao processo VIP.** Reaproveite o padrão de sessão interativa e Job Object de `agent/native/desktop-host.c`. Separe binários, AppId, diretórios, IPC e estado da Standard. No IPC, vincule identidade do usuário, sessão, janela, PID, processo e revisão confirmada. Entregue estado e quadros ao receptor por um canal local autenticado e com limites de tamanho. Estabeleça uma fonte confiável de identidade por quadro e de verificação de menus ou telas administrativas. Se só estiver disponível o HWND com dimensões iguais, mantenha o fluxo como prévia. Teste troca de canais e página automática com resolução igual.
3. **Parear e registrar grupos.** Use as APIs existentes com prova de instalação e escopo de organização, local e câmeras. Faça uma validação PoP por requisição e uma consulta escopada para o conjunto. O endpoint privado de grupos já persiste revisão, posição e vínculo com prova de instalação e nonce. A operação valida os direitos de todas as câmeras e o projeto VIP. O editor local confirma o mapa nesse contrato. Use a revisão ativa para reabrir o mapa no mesmo computador. Use o endpoint privado de pareamento VIP e um local lógico dedicado sem Agent Standard ou códigos Standard em vigor. A migração da branch reserva esse local, grava a chave e impede que o pareamento legado substitua a instalação VIP. A instalação VIP não recebe bearer Standard. O teste local provisiona o hash do código e exercita o cliente de pareamento assinado via HTTP. A rota fica desabilitada sem `MONITORIA_VIP_MOSAIC_PAIRING_ENABLED=true`. Ligue o servidor do editor ao aplicativo instalado e recupere a configuração remota dos grupos na inicialização. O vínculo de uma mesma câmera a dois programas permanece excluído pelo contrato atual.
4. **Integrar gravação e resultado operacional.** Conecte o produtor nativo à gravação circular por janela e revisão. Configure a limpeza periódica com `prune` e, na inicialização, trate segmentos de processos interrompidos dentro do diretório VIP protegido. Exercite suspensão por falta de espaço e descarte quando a autorização mudar. Forneça ao renderizador apenas intervalos em que a identidade da câmera foi confirmada. Integre o JPEG e o MP4 aos contratos de evidência, fila idempotente e retenção existentes. Teste períodos, fotos, vídeos, avisos e exclusão. As referências e arquivos do mosaico inteiro ficam restritos à máquina.
   Repita o teste de recorte com o FFmpeg LGPL da distribuição, usando `MONITORIA_VIP_TEST_FFMPEG` e `MONITORIA_VIP_TEST_FFPROBE` para indicar os executáveis antes de rodar `test/agent-vip-mosaic-evidence.test.ts`. O Linux de desenvolvimento usou o encoder de testes do host. O pipeline da distribuição usa `libopenh264`.
5. **Conectar o processamento agrupado.** Aplique `reserve_vip_mosaic_batch` antes de qualquer chamada. Use IDs e imagens resolvidos no servidor, com limites de imagens, bytes, pixels e tokens. Configure o adaptador para uma única chamada sem retentativa transparente. Registre o recibo uma vez e persista os resultados validados antes de materializar eventos por câmera. Se houver timeout com cobrança incerta, preserve a reserva e faça a reconciliação pelo recibo do provedor. Use `usage_events` como fonte da contabilização financeira e leia o rateio em separado. Rode a comparação com cenas autorizadas e relate custo observado, precisão, cobertura e armazenamento.
6. **Preparar o pacote Beta somente após o fluxo integrado.** Reaproveite as ferramentas de assinatura e mantenha nome `MonitorIA-VIP-Setup.exe`, versão `1.0.0-beta.1`, AppId, canal e rollback exclusivos. Rode uma única campanha manual Windows com instalação limpa e coexistência. Verifique Authenticode, hashes e Draft privado. A Beta requer teste em Windows real e homologação com o VMS do piloto antes de distribuição.

## Regressão local

```sh
node --import tsx --test test/agent-vip-mosaic.test.ts test/agent-vip-mosaic-evidence.test.ts test/vip-mosaic-vision.test.ts test/vip-mosaic-database.test.ts
node_modules/.bin/tsc --noEmit -p agent/tsconfig.json
node_modules/.bin/tsc --noEmit -p tsconfig.json
```

A leitura financeira usa uma flag inicialmente desligada. Cadastro de grupos, produtor nativo de segmentos, integração dos provedores ao serviço, medição de cobrança e instalador Beta ainda requerem a execução acima. A descrição do estado do simulador e as medidas sintéticas estão no [guia do Mosaico](MOSAICO-BETA.md).

### Compilação pública com assinatura privada

O preflight privado 46010938082 foi bloqueado por faturamento. O workflow
`build-vip-mosaic-rc1-windows.yml` do Downloads fixa o SHA privado
`8f409e2e0e446e93a77c53af7becb1839392bbd9` e produz somente um envelope CMS
AES-256-GCM, com retenção de três dias. O certificado público fornecido no despacho
serve apenas à transferência. A chave correspondente permanece no Windows do
proprietário, fora do GitHub e separada da assinatura de código.

No Windows do proprietário, gere o certificado de transferência no perfil privado.
Proteja o diretório com ACL para a conta do runner temporário.

```powershell
$inbox = Join-Path $env:LOCALAPPDATA 'MonitorIA-VIP-RC1-Transfer'
New-Item -ItemType Directory -Path $inbox
openssl req -x509 -nodes -newkey rsa:3072 -keyout "$inbox/recipient-key.pem" -out "$inbox/recipient.pem" -subj /CN=MonitorIA-VIP-RC1 -days 3
openssl x509 -in "$inbox/recipient.pem" -outform DER -out "$inbox/recipient.der"
$certificate = [Convert]::ToBase64String([IO.File]::ReadAllBytes("$inbox/recipient.der"))
gh workflow run build-vip-mosaic-rc1-windows.yml --repo BigCorps/MonitorIA-Downloads -f recipient_certificate=$certificate
```

Após integrar somente o workflow público revisado, despache na main do Downloads.
Confira o workflow, o SHA público, o SHA privado e o digest CMS no run oficial.
Baixe apenas o artifact daquele run em `$inbox`. Autorize um runner temporário
exclusivo do repositório privado com os rótulos `Windows`, `X64` e
`monitoria-vip-signing`, usando a mesma conta do perfil. O runner precisa de
PowerShell 7, OpenSSL, Git Bash, GitHub CLI e Inno Setup 6. A revisão seguinte do
workflow privado precisa de aprovação própria antes de atualizar seu registro na
main. Despache a branch VIP com `approved_sha` apontando à revisão do assinador,
`preflight_only=false` e `prepared_manifest_sha256` igual ao digest CMS anotado.
A etapa privada não recompila, mantém eSigner e a chave de manifesto no repositório
privado e usa o SHA original da compilação no manifesto. Remova o runner temporário
e os arquivos de transferência após a entrega. O Draft e o artifact privado assinado
podem ser recuperados dentro do prazo previsto.
