# PR #151 — proteção da fila e laboratório isolado

Validação em 15/11/2026, a partir de `b8404e358137e18cd6a02389afa80c00404d099e`, exclusivamente na branch `fix/agent-video-concurrency-gate`, em worktree isolado. O commit local `60da0495` não foi necessário. Nenhuma sincronização, merge ou rebase com a main.

## Comportamento

- Leases de fontes começam na descoberta/seleção, antes da admissão FIFO, e permanecem até o fechamento efetivo dos subprocessos. Referências sobrepostas são contadas.
- Poda revalida as referências imediatamente antes de reservar a exclusão. Reservas impedem novo leitor durante `rm`; esse leitor recebe `video_source_removing` e não inicia FFmpeg sobre a fonte em exclusão. Fontes que já haviam sido excluídas antes da descoberta não podem ser recuperadas por este gate.
- Remoção explícita de `.sources` e `.pinning` espera leitores ativos e trabalhos na fila. Cópias e recuperação também recebem leases. Preservação, recuperação e remoção da mesma evidência são serializadas por diretório de evento, mesmo com capacidade maior que um.
- `AbortSignal` atravessa os builders e o buffer público. Cancelar uma espera remove só aquela entrada. Parar a timeline cancela seus subprocessos e esperas; esta validação não iniciou nem parou um Agent de produção.
- Timeout/cancelamento envia SIGTERM e, após 2 segundos, SIGKILL. O slot e as fontes só são liberados em `close`, inclusive em erro de spawn. Se o kernel não encerrar o processo, o slot permanece ocupado por segurança.
- Cada tentativa usa diretório temporário exclusivo; falhas/cancelamentos removem apenas sua tentativa. Fontes duráveis e manifesto permanecem disponíveis para recuperação conforme a política de retenção existente.

## Testes reproduzíveis

Com dependências já instaladas, na raiz do repositório:

```sh
npx tsc --noEmit -p agent/tsconfig.json
node --import tsx --test test/agent-video-work-queue.test.ts test/agent-video-source-lifetime.test.ts test/agent-0103-early-pinning.test.ts test/agent-0103-timeline-segment-timing.test.ts
MONITORIA_TEST_OPENH264_FFMPEG=/caminho/isolado/bin/ffmpeg node --import tsx --test test/agent-video-openh264-lab.test.ts
```

O teste OpenH264 exige opt-in e FFprobe no mesmo diretório do FFmpeg. Sem essa variável, ele é explicitamente marcado como skipped, nunca interpretado como aprovação do codec. A entrada padrão é lavfi/MPEG-2 sintética, 1280×720, 12 fps, 310 s. `MONITORIA_TEST_SYNTHETIC_SOURCE` permite reutilizar exclusivamente essa entrada sintética local. Nenhum serviço, pareamento, câmera ou RTSP é necessário. O workflow de fila passa a executar também as regressões de lifecycle; não acrescenta novos builds nativos ou gatilhos de release.

Regressões cobrem ENOENT por backlog/poda, proteção adquirida depois da varredura, remoção de diretório com leitores ativos, reserva de exclusão, contagem de referências, cancelamento FIFO, stop na fila, erro de spawn, SIGTERM ignorado e SIGKILL, liberação somente após término, recuperação e colisões de preservação/recuperação/remoção com capacidade dois.

OpenH264 real passou pelo builder de produção:

| Saída | Duração verificada | Tamanho |
| --- | --- | --- |
| Clipe 125 s | 125,000 s | 9.349.250 bytes |
| Clipe 310 s | 310,000 s | 23.187.763 bytes |
| Recuperação durável | 125,000 s | 9.349.250 bytes |

Todas as saídas: H.264, 1280×720, 12 fps, decodificação integral sem erro. O hash SHA-256 da fonte permaneceu igual após backlog, poda, timeout, cancelamento e recuperação. Backlog sintético: FIFO, máximo de um builder ativo. Falha de preservação manteve TS + job.json; recuperação produziu MP4 e metadados válidos, removendo as cópias só após concluir.

FFmpeg isolado: build Linux LGPL BtbN `ffmpeg-master-latest-linux64-lgpl`, baixado no laboratório em sessão anterior; executável SHA-256 `27db600fc9fcba0ed2d6457f912811c7c6de2732bfdd20e0487722a4a48c06f2`. URL: https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-lgpl.tar.xz . Nenhum pacote instalado na VM. O binário do sistema não oferece libopenh264.

## Limites para homologação

Revisão independente aprovou o código para a branch da PR, sem autorizar produção. Typecheck passou; a rodada final teve 30/30 testes aprovados, incluindo OpenH264 sem skips; regressões adicionais de timeline/RTSP/política tiveram 52 aprovações e um teste de preservação do ring sob soft-cap skipped porque o laboratório tem menos de 6 GiB livres (o guard dessa política é desativado nessa condição).

O limitador continua local a cada processo. Agents independentes ainda podem transcodificar simultaneamente; um OpenH264 pode consumir vários núcleos. Não houve medição representativa de CPU/backlog sustentado na VM de 4 vCPU, homologação Windows/Bun ou validação do binário distribuído. O laboratório usa FFmpeg diferente do empacotado. Leases não sobrevivem à morte do processo; a recuperação durável existente continua necessária. Retenção de evidência ociosa sob pressão de disco permanece sujeita à política existente.

Nenhum Agent de produção reiniciado, câmera alterada, RTSP de produção acessado, pacote instalado na VM, release publicada ou alteração feita na main. Sincronização com main fica para depois do onboarding, conforme solicitado.
