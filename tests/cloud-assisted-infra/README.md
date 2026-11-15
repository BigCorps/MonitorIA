# Validação local descartável da infraestrutura

Nenhum teste acessa a DataVirtua, a VM atual, Supabase, câmera de cliente ou IA.

```sh
python3 -m unittest discover -s tests/cloud-assisted-infra -v
node scripts/verify-cloud-gateway-contract.mjs
MONITORIA_TEST_DOCKER=true node --import tsx --test test/cloud-assisted*.test.ts

docker build -f tests/cloud-assisted-infra/Dockerfile.validation -t monitoria-cloud-validation:ubuntu22 tests/cloud-assisted-infra
docker run --rm --network none --cap-add NET_ADMIN --cap-add SYS_ADMIN --security-opt apparmor=unconfined --mount type=bind,source="$PWD",target=/repo,readonly monitoria-cloud-validation:ubuntu22 python3 /repo/tests/cloud-assisted-infra/namespace-smoke.py
```

O container recebe capabilities apenas para seus namespaces e mounts descartáveis, sem porta publicada nem volume gravável do host. Seu /proc/sys é remontado no container para testar os sysctls de rede dos namespaces criados. Não usar `--network host` ou montar cgroup/raiz do host. O teste valida regras nft, ShellCheck, units com systemd 249 do Ubuntu 22.04 e duas redes/usuários/estados isolados. Executáveis fictícios servem **apenas** para verificar paths de units: não são Agent homologado, não sobem como serviço e não entram na distribuição.

Para transporte real com fontes sintéticas, baixar fora do repositório o **MediaMTX 1.21.1 oficial**, conferir SHA-256 `653abc672a3e693f8d3b2717752492fdcfb8072291ec108d03d3dd857411b0ee` do tar linux_amd64 e extrair somente o binário:

```sh
python3 tests/cloud-assisted-infra/media-smoke.py --mediamtx /CAMINHO/LOCAL/VERIFICADO/mediamtx
```

Usa FFmpeg instalado, testsrc2, listeners exclusivamente 127.0.0.1 com portas efêmeras e arquivos temporários removidos ao concluir. Testa RTMP/RTSP pull → relay RTSP → JPEG e MP4 de 1 segundo, duas leituras com interrupção e reinício do publisher upstream, sem IA ou gravação contínua. Este teste não lê câmera real, não inicia trial, não gera acontecimento comercial e não comprova instalação/reboot na VPS.

Resultado registrado em 15/11/2026: TypeScript em Node 22.23.5; 31 testes de backend/gateway/regressão/concurrency PostgreSQL 17; 5 testes Python; compatibilidade estrutural com contrato do frontend `4f25d192`; validação Ubuntu 22.04 e teste de duas redes isoladas; transporte sintético MediaMTX 1.21.1 aprovado. O roteiro de homologação comercial e os testes de sessão/browser/VM/câmera real permanecem em `docs/operations/CLOUD-ASSISTED-VPS-RUNBOOK.md`.

## Preparação final1.0.5

O smoke oficial novo usa os dois tarballs com SHA fixado, já baixados/verificados fora do repo. Não compila ou instala na VPS:

```sh
docker run --rm --network none --mount type=bind,source="$PWD",target=/repo,readonly --mount type=bind,source=/CAMINHO/ARQUIVOS/VERIFICADOS,target=/artifacts,readonly monitoria-cloud-validation:ubuntu22 python3 /repo/tests/cloud-assisted-infra/official-agent-smoke.py
```

Esperados em /artifacts: agent.tar.gz e mediamtx.tar.gz. Asserts impedem executar o smoke no hostname real e fora de container. Valida topdir oficial, self-test, FFmpeg/FFprobe e IPC real sem pareamento/rede. Passou em15/11/2026 com os hashes do runbook. Não prova câmera/PoP/enrollment/backend real. Transporte usa /stream0 (catálogo congelado1.0.5); manualRtspUrl não é suportado por essa release.

A nova preparação Windows rejeita checkout diferente/sujo, scripts não rastreados e conteúdo inesperado no bundle; execução real PowerShell/SSH fica para segunda-feira. Unittest/ShellCheck verificam os arquivos, sem alegar teste real Windows.
