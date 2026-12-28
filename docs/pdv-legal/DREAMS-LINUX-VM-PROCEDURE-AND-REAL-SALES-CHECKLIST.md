# Dreams Foods — procedimento da VM Linux e checklist de vendas reais (31/10/2026)

**Nada disto foi executado.** VM, câmera, RTMP Intelbras, Supabase de produção e downloads oficiais
permanecem intocados. Executar somente com autorização expressa e janela aprovada.

## Pacote

- Fonte recomendada: `066f4d0` (mesmo binário do candidato; corrige o rollback após crash-loop —
  `systemctl reset-failed` antes de `start`). Binário `monitoria-agent` reproduzível:
  `9e20e3b325464dc07148b3e2e69fc29f2b554f08f3024f0c52a63879f37831af`.
- Arquivo local de prova (não oficial, não assinado): `monitoria-agent-pdv-linux-x64-1.0.6-066f4d00f46e.tar.gz`
  = `17f249c327ef0ed588df5d57c3296a6bbda2189d42d22283fb8cc2bec9d1c131`. O `.tar.gz` não é reproduzível
  (timestamps/uid do tar/gzip); vincular qualquer pacote à fonte pelo `pilot-manifest.json →
  files.monitoria-agent.sha256 = 9e20e3b3…`.
- Candidato anterior `edbee526…` (fonte `433fe54`) **não foi testado** (nenhum artifact disponível). Se usado,
  o passo manual `reset-failed` do rollback (abaixo) é obrigatório.
- Pacote oficial: gerar por `workflow_dispatch` de `build-linux-pdv-preview.yml` em `066f4d0` (ou posterior),
  após o desbloqueio de faturamento do GitHub Actions, e repetir `ubuntu-service-gate.sh` com esse arquivo exato.

## Fatos do instalador (verificados no código e em systemd 255)
- `install.py --upgrade` will **not** do a first install or pairing. It requires the existing common 1.0.6 (`/opt/monitoria/monitoria-agent` sha `71feb130…`) or an already-installed pilot variant.
- Preflight requires: root; x86_64; `ID=ubuntu`; no symlinks for `/opt/monitoria`, `/var/lib/monitoria`, the unit or the binary; a running systemd; ≥2 GiB free on `/opt`'s filesystem **and** on `/var/lib/monitoria`; `runuser -u monitoria -- /opt/monitoria/monitoria-agent status` answering.
- The snapshot copies **only** `/opt/monitoria` and the unit, into root-only `/var/lib/monitoria-pdv-upgrades/upgrade-*`, about 240 MB each, never pruned. It does **not** back up `/var/lib/monitoria`.
- `verify()` runs before any service change: inventory, modes, hashes, symlinks, `pdv-pilot-info`, `self-test`, `ffmpeg -version`.
- Success requires the running service's IPC readiness to report `serviceVariantConfirmed=true` within about 20 s. Otherwise automatic restore runs.
- Rollback needs `/var/lib/monitoria-pdv-upgrades/common-backup`, whose snapshot binary must hash to `ordinaryCoreSha256`.

### 1 Backup (before anything)

```bash
# 0) Hypervisor-level VM snapshot (preferred, recoverable).
# 1) Record baseline (no secrets printed):
sudo sha256sum /opt/monitoria/monitoria-agent              # must be 71feb1305751bb6e6e296ef6ca583aaa49f31f6ff3ffd79a59fdb861718eb957
sudo systemctl is-active monitoria-agent.service
sudo systemctl show monitoria-agent.service -p NRestarts -p Result -p MainPID
sudo runuser -u monitoria -- env LD_LIBRARY_PATH=/opt/monitoria/ffmpeg/lib /opt/monitoria/monitoria-agent status >/dev/null && echo status-ok
df -h /opt /var/lib/monitoria                               # >=2GiB free on both (plan ~0.5GiB more for snapshots)
findmnt -no OPTIONS /root                                   # staging dir must NOT be noexec
# 2) Private, root-only copy of state (pairing/identity/queues). For disaster recovery only:
#    never restore it over a newer queue (see docs).
sudo install -d -m 0700 /root/monitoria-pdv-backup
sudo tar --numeric-owner -cpzf /root/monitoria-pdv-backup/var-lib-monitoria-$(date -u +%Y%m%dT%H%M%SZ).tgz -C /var/lib monitoria
sudo cp -a /etc/systemd/system/monitoria-agent.service /root/monitoria-pdv-backup/
sudo chmod -R go-rwx /root/monitoria-pdv-backup
```

### 2 Install (upgrade common → pilot)

```bash
sudo install -d -m 0700 /root/monitoria-pdv-staging && cd /root/monitoria-pdv-staging
# copy archive + SHA256SUMS.txt + pilot-manifest.json here via the private channel; confirm the hash out-of-band
sha256sum --check SHA256SUMS.txt
tar xzf monitoria-agent-pdv-linux-x64-1.0.6-<source12>.tar.gz
cd monitoria-agent-pdv-linux-x64-1.0.6-<source12>
python3 -c "import json;print(json.load(open('pilot-manifest.json'))['files']['monitoria-agent']['sha256'])"   # 9e20e3b3… if built from 433fe54/066f4d0
sudo python3 install.py --check                              # integrity + self-test only; no service change
sudo python3 install.py --upgrade --acknowledge-pilot        # stops, stages, swaps, starts, confirms variant via IPC
```

### 3 Health check

```bash
sudo systemctl is-active monitoria-agent.service             # active
sudo systemctl show monitoria-agent.service -p NRestarts -p Result -p CPUQuotaPerSecUSec -p MemoryHigh -p MemoryMax -p TasksMax
#   expect CPUQuotaPerSecUSec=1.5s MemoryHigh=805306368 MemoryMax=1073741824 TasksMax=128, NRestarts stable over time
sudo runuser -u monitoria -- /opt/monitoria/monitoria-agent pdv-pilot-info
#   variant=pdv-diagnostic-pilot coreVersion=1.0.6 diagnosticOnly=true productionReconciliationReady=false experimentalTimingEnabled=false
sudo runuser -u monitoria -- /opt/monitoria/monitoria-agent pdv-pilot-readiness; echo rc=$?
#   rc 0 or 2; serviceVariantConfirmed=true, endToEndReady=false, productionReconciliationReady=false
sudo runuser -u monitoria -- env LD_LIBRARY_PATH=/opt/monitoria/ffmpeg/lib /opt/monitoria/monitoria-agent status >/dev/null && echo status-ok
sudo cat /var/lib/monitoria-pdv-upgrades/common-backup      # must exist (rollback anchor)
sudo journalctl -u monitoria-agent.service -n 50 --no-pager  # review locally; never paste tokens/RTSP
sudo systemctl show monitoria-agent.service -p MemoryCurrent; top -b -n1 -p "$(systemctl show -p MainPID --value monitoria-agent.service)"
```

### 4 Rollback to common 1.0.6 (also when the pilot is stopped or crash-looping)

```bash
cd /root/monitoria-pdv-staging/monitoria-agent-pdv-linux-x64-1.0.6-<source12>
# REQUIRED with the candidate built from 433fe54 (edbee526… / 688123d2…): clear the systemd start limit first.
# Harmless with the fixed 066f4d0 build, which does this itself.
sudo systemctl stop monitoria-agent.service
sudo systemctl reset-failed monitoria-agent.service
sudo python3 install.py --rollback --acknowledge-pilot
sudo systemctl is-active monitoria-agent.service
sudo sha256sum /opt/monitoria/monitoria-agent                # 71feb1305751bb6e6e296ef6ca583aaa49f31f6ff3ffd79a59fdb861718eb957
sudo runuser -u monitoria -- env LD_LIBRARY_PATH=/opt/monitoria/ffmpeg/lib /opt/monitoria/monitoria-agent status >/dev/null && echo status-ok
# If a rollback already failed with "Operation failed": the common binary and unit are already restored on disk.
#   sudo systemctl reset-failed monitoria-agent.service && sudo systemctl start monitoria-agent.service
#   then re-run the three checks above. Remove leftover /opt/.monitoria-*displaced-* only after status-ok.
```

Never: run `install.sh --uninstall`, delete `/var/lib/monitoria`, restore an old `/var/lib/monitoria` tarball over newer queues, or share `/var/lib/monitoria-pdv-upgrades` or the backups (they contain private operational material).


## Checklist de vendas reais LIFE (esquerdo `8CFE728B0857`) e IDEAL (direito `FC77706E2048`) — filial 37766

Pré-requisitos: autorização do operador; VM com pacote acima e health check OK; câmera reativada somente com
autorização; perfil v5 ativo (2 serviço + 4 exclusão) inalterado; gates de conciliação OFF; observador humano
com relógio sincronizado (NTP) e planilha de SKU/unidades; nenhuma exposição de imagens fora do fluxo privado.

1. **Calibração de relógio**: evento visual marcado (ex.: cartão exibido no balcão) às hh:mm:ss anotadas,
   registrar PTS do quadro e o horário do TabletCloud; medir offset e incerteza.
2. **Venda isolada LIFE** (1 item, sem cruzar zonas) — esperado: sessão só na zona LIFE; venda fiscal importada
   com itens/quantidade; nenhuma sessão/transferência na IDEAL.
3. **Venda isolada IDEAL** (3 itens iguais) — idem, com quantidade inteira.
4. **Vendas simultâneas** LIFE e IDEAL iniciadas com < 10 s de diferença, itens distintos e sem cruzamento.
5. **Transferência temporária conhecida** (produtos da IDEAL repousam no balcão LIFE e voltam ensacados à IDEAL)
   — esperado: `inconclusive`, nenhuma unidade atribuída ao LIFE, nenhuma venda fictícia.
6. **Objetos semelhantes**: duas garrafas idênticas, uma em cada balcão — esperado: nenhum vínculo.
7. **Oclusão**: mão cobrindo o item > 1 s durante a passagem — esperado: `inconclusive`.
8. **Cancelamento parcial** (1 item da venda IDEAL) e **cancelamento total** (venda LIFE): projeções do terminal
   afetado invalidadas, histórico preservado, vizinho intacto.
9. **Quantidade fracionária** (produto por peso, se houver) e **reprocessamento** do mesmo período: sem duplicar
   vendas/itens.
10. **Perda de conexão**: desconectar a rede da VM por 2 min durante uma sessão — filas duráveis, retry sem trocar
    IDs de sessão/evidência; lacunas aparecem como `frame_loss`/cobertura incompleta.
11. **Revogação** de uma zona (desativar vínculo LIFE): IDEAL continua capturando; LIFE para na próxima janela.
12. **Retirada final da sacola**: não gera nova venda nem transferência.

Para cada caso registrar: IDs de venda, horário do PDV, PTS/IDs/hashes dos quadros, versão da ROI, resultado
da conferência e auditoria humana de SKU/unidades. Aprovação comercial exige todos os casos coerentes,
calibração medida, detector/tracker homologado e decisão do operador — fixtures sintéticas não bastam.
