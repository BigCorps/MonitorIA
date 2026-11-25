# Retomada do MonitorIA VIP Mosaico

## Base e limites de trabalho

Use a branch `feature/vip-agent-mosaic-1.0.0` do repositório privado BigCorps/MonitorIA. Sua base assinada é `46c9d2ff4b67ba30123aa839426c03ad89a096ed`. A `main` já recebeu a integração web da Standard em `5832d6e941112f3c194c4f1d5c418c279ea7a645`. Antes de abrir uma PR de integração da Beta, compare a branch com a `main` atual e transporte somente os commits do Mosaico se isso evitar reaplicar a campanha de assinatura ou as mudanças da Standard.

Mantenha a publicação condicionada à homologação da Standard e da Beta. Merge, migração remota, ativação de flags, pilotos em cliente e publicação exigem as aprovações do projeto.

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

Use `MONITORIA_VIP_CHROMIUM` para apontar ao executável do navegador se necessário. O teste usa a página real do simulador, recortes de vídeo reais, a fila persistente em diretório descartável e as funções de reserva e recibo da migration do piloto em PGlite. Trocar a origem dos dois primeiros canais mantém a resolução e bloqueia a atribuição até nova confirmação. A execução local também valida o pareamento assinado em um local VIP dedicado, com uma instalação Standard ativa em outro local. As câmeras e direitos são semeados no banco de teste. O mesmo contrato de cadastro de grupos da API valida o lote assinado, impede replay e rejeita revisões antigas ou câmeras fora do local. A execução comum usa respostas fixas no provedor e termina com resultados locais.

A opção `--paid-calls N` usa as credenciais do ambiente de laboratório, seleciona o provedor pela política VIP e faz no máximo N chamadas naquela execução. Use 1 para 12 ou 24 câmeras e 3 para 64. Use credencial de projeto de teste com limite próprio. A reserva local por chamada serve para testar orçamentação no banco e não impõe um teto de faturamento ao provedor. A saída distingue tokens informados, custo estimado e cobrança real desconhecida. O diretório de recibos informado pelo script permanece após a execução. A avaliação contém apenas uma cena sintética positiva e não serve como medição de precisão geral.

O teste da página não executa a API Windows Graphics Capture. A camada de captura nativa, o pareamento, a publicação no dashboard, a retenção e as notificações requerem o fluxo abaixo.

## Ordem para concluir

1. **Empacotar a prévia e testar a janela escolhida.** O GitHub recusou iniciar o [Gate 4 privado](https://github.com/BigCorps/MonitorIA/actions/runs/45692005772) por cobrança. Use exclusivamente o workflow manual `build-monitoria-vip-mosaic-beta.yml` em BigCorps/MonitorIA-Downloads, na branch revisada abaixo com a conta `BigCorps`, ou na `main` pública após a correção ser integrada. O workflow compila a revisão privada fixada e prepara um ZIP interno identificado como prévia sem assinatura em Draft, com o simulador offline e o SHA-256. A hospedagem em Draft exige acesso de colaborador. O ZIP permite testar sem instalador, SDK ou compilador.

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
3. **Parear e registrar grupos.** Use as APIs existentes com prova de instalação e escopo de organização, local e câmeras. Faça uma validação PoP por requisição e uma consulta escopada para o conjunto. O endpoint privado de grupos já persiste revisão, posição e vínculo com prova de instalação e nonce. A operação valida os direitos de todas as câmeras e o projeto VIP. Ligue o aplicativo a esse contrato depois da confirmação visual do mapa de câmeras. Use o endpoint privado de pareamento VIP e um local lógico dedicado sem Agent Standard ou códigos Standard em vigor. A migração da branch reserva esse local, grava a chave e impede que o pareamento legado substitua a instalação VIP. A instalação VIP não recebe bearer Standard. O teste local provisiona diretamente o hash do código e gera a prova de instalação. A rota fica desabilitada sem `MONITORIA_VIP_MOSAIC_PAIRING_ENABLED=true`. Ainda é necessário integrar emissão pelo operador, cofre e consumo no aplicativo e recuperação do estado de configuração pelo aplicativo. O vínculo de uma mesma câmera a dois programas permanece excluído pelo contrato atual.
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
