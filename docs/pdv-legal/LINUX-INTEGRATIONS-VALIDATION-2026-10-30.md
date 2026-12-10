# Linux Integrações1.0.6 — evidência histórica da rodada de30/10/2026

> Relatório histórico da versão anterior de uma zona. O contrato de duas zonas e as validações posteriores estão em `DREAMS-LINUX-TEMPORAL-PARITY.md` e na PR #115. O pacote e o SHA abaixo não são o candidato atual.

## Resultado e fonte

Pacote privado preparado para **homologação técnica Ubuntu x64 com uma zona explicitamente autorizada**. Não homologado na VM Dreams Foods, não validado com vídeos reais, não instalado na Cloud e não pronto para conciliação fiscal ou dois terminais simultâneos na mesma câmera.

Fonte compilada/empacotada: `ecdfd1da25b2f1f2101258d214009175138eeeb4`, continuação da PR115 (`a4c22a9`). Main de referência `a86488c6bae00daedd0aafbe527e1d13f9755cb6`, preservada. Nenhum arquivo `agent/**`, Android ou instalador Linux comum foi alterado; a integração usa o entrypoint Windows compartilhado.

- Arquivo: `monitoria-agent-pdv-linux-x64-1.0.6-ecdfd1da25b2.tar.gz`.
- SHA256: `5e959d1612a30ff9ad49e26e483d9f0e292d80db0955e2b0860448032733c570`.
- Base/rollback: Linux comum1.0.6, archive `13dce23be54e890d407a36b1cce84b7e17075a11db3d0704fc9d990cb3a5724e`, manifesto Ed25519 verificado contra fingerprint canônica.
- Variante: `pdv-diagnostic-pilot`, `diagnosticOnly=true`, `productionReconciliationReady=false`. Não se gerou nova chave/assinatura de distribuição.
- Alterações posteriores à fonte do pacote são somente CI/documentação: expõem o workflow Linux pelo dispatcher manual já registrado, sem mudar o executável, instalador ou dependências do pacote validado. O SHA fonte do manifesto não é substituído pelo SHA de documentação.

## Gates comprovados

| Gate | Evidência |
| --- | --- |
| TypeScript Agent | `tsc --noEmit -p agent/tsconfig.json`, Node22.23.4: PASS |
| Build Linux real | Bun1.3.14 baseline, Ubuntu24.04 amd64, ELF64 executado, self-test e `pdv-pilot-info`: PASS |
| Dependências | FFmpeg/FFprobe8.1.2 oficiais, bibliotecas empacotadas, OpenH264 e LGPL sem `--enable-gpl`: PASS |
| Testes Node | **51/51 PASS,0skip**, integração compartilhada, pacote, paridade e RTSP real sintético |
| Instalador transacional | **10/10 PASS** funcionais de filesystem com comandos de serviço simulados; não confundir com gate systemd abaixo |
| Ubuntu/systemd real | Instalar comum em máquina descartável; atualizar para piloto; confirmar identidade IPC; reiniciar; parar serviço e fazer rollback explícito; induzir ExecStart inválido e recuperar automaticamente: PASS |
| Preservação | Hashes de arquivos sintéticos de identidade/fila e binário comum após rollback: PASS; nenhum pareamento real executado |
| Segurança | Pacote/inventário, caminhos fixos, lock exclusivo, symlinks, falha de verificação/disco, variante incorreta, controles sob Python otimizado: PASS |
| CI | actionlint, bash syntax, git diff--check: PASS; workflow somente manual preparado, **Actions não executado nesta rodada** |
| Revisão | Revisor independente favorável ao pacote privado de revisão; sem aprovação de produção |

A execução final foi em Ubuntu24.04 com systemd/cgroups reais, `--network none` e RTSP somente no loopback, sob CPUQuota150%, MemoryHigh768MiB/MemoryMax1GiB e TasksMax128. Isso não comprova convivência24h com a carga da VM comercial.

## Evidência temporal, não conferência de produtos

O fixture MediaMTX1.21.3 de origem/hash fixados recebeu vídeo **inteiramente gerado por FFmpeg**. O Core real decodificou o stream, abriu uma janela de atividade autorizada e colocou o clipe na outbox. O sampler real extraiu64 JPEGs ordenados e limitados; fonte medida100ms, amostragem selecionada200ms na execução inicial. Foram observadas21 amostras comuns e71 temporais na primeira execução sob quotas; os testes finais repetem as condições e não exigem exatamente esses números de agendamento.

A falha de upload reteve o clipe; recriar a outbox respeitou o retry persistido. Encerrar/reabrir o publisher produziu reconexão e retomada de quadros. Cobertura permaneceu `sampled_not_complete`, relógio não calibrado e `realPurchaseValidated=false`.

O teste negativo com textura densa ultrapassa2.5MiB e é rejeitado. Não se reduziu esse limite nem se chamou a evidência de completa para obter resultado verde. A fixture inicial de fundo uniforme gerou um clipe abaixo do limite mínimo existente10KB; a fixture densa seguinte excedeu o teto de JPEGs. Ajustou-se somente a mídia sintética para a prova positiva e manteve-se o caso negativo explícito.

O teste antigo de decoder temporário falhou no container com `/tmp` montado `noexec`. A execução isolada confirmou a causa. Usou-se TMPDIR privado com execução permitida, equivalente ao caminho da unit; prazo e Core permaneceram iguais. Limitou-se a suíte a2workers para não multiplicar processos acima do orçamento. A rodada final teve51 aprovações sem skips.

## Instalação e rollback — somente após checkpoint autorizado

Distribuir juntos o archive, manifesto e `SHA256SUMS.txt` por canal privado. Conferir o hash por canal separado e nunca executar pacote de origem desconhecida. O hash novo comprova integridade, não assinatura criptográfica nova.

```bash
sha256sum --check SHA256SUMS.txt
tar xzf monitoria-agent-pdv-linux-x64-1.0.6-ecdfd1da25b2.tar.gz
cd monitoria-agent-pdv-linux-x64-1.0.6-ecdfd1da25b2
python3 install.py --check
# SOMENTE depois de backup, janela e autorização do operador:
sudo python3 install.py --upgrade --acknowledge-pilot
sudo systemctl is-active monitoria-agent.service
sudo runuser -u monitoria -- /opt/monitoria/monitoria-agent pdv-pilot-readiness
# Reversão inclusive se o piloto não iniciar:
sudo python3 install.py --rollback --acknowledge-pilot
```

Não usar uninstall, apagar `/var/lib/monitoria` ou sobrescrever a fila com backup antigo. Snapshots privados de aplicação/unit ficam em `/var/lib/monitoria-pdv-upgrades`; preservar até encerrar o piloto.

## Pendências efetivas

1. Aprovação da revisão/instalação, backup/restauração e janela na VM real; nenhum install automático.
2. Homologação com a carga comercial: câmera real autorizada, perfilv5/ROI/exclusões, CPU/RAM/disco, relógios, quedas e continuidade comum/temporal ao longo do tempo.
3. Uma zona/terminal por câmera no contrato atual. A inspeção SQL foi somente leitura dos índices; nenhum dado de cliente foi exportado. PR116 é RFC Draft de evolução v2, não implementação/migration instalada.
4. Não ativar conciliação de IDEAL+LIFE simultaneamente por este pacote. Ausência de venda, horário próximo e cancelamento parcial não provam divergência.
5. Aprovação separada de gates e orçamento do backend. Nenhuma chamada paga, flag, débito ou pipeline fiscal foi habilitado.
6. Publicação privada opcional pelo workflow manual após checar Actions/billing/storage; nada foi publicado ou alterado nos downloads oficiais, Windows/Android, Store ou banner.

Sem vídeos reais autorizados disponíveis no runtime; nenhum teste de precisão real foi substituído por fixtures. O pacote é de diagnóstico e coleta, não evidência de conferência fiscal homologada.
