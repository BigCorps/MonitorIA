MonitorIA - 2C, piloto exclusivo GERAL - Rubi / Minha Quitandinha
Base homologada Cloud-Link 1.0.6: caf0eccfc633a7d4afd1491c50888084d2e60b31 (binário ativo 782dd740...).
Fonte candidata GitHub: BigCorps/MonitorIA, branch pilot/phase2c-cloudlink-rubi, commit d1f16299ba79a0683ab0522413654bd7aeeb6f82.
Somente transporte: opt-in local, manifesto, upload privado e confirm; fallback com os mesmos bytes/eventId.
Build Bun 1.3.14, index-v106.ts, linux-x64-baseline, sem autoload dotenv/bunfig.
Typecheck e 34/34 testes (captura, continuidade RTSP, pinning, fiscal, transporte e fallback), self-test aprovada.
Não é release público, não publicar instaladores/tags/Windows.
1. Conferir o SHA-256 do arquivo tar.gz informado.
2. Extrair em diretório privado, executar checksum: sha256sum -c SHA256SUMS.txt
3. sudo bash instalar-piloto-rubi.sh --stage (copia em diretório separado, sem reiniciar).
4. Não ativar antes de o responsável confirmar a publicação do web SHA 03db2b619a1d54f7537a2063ac372394f1a3e165 pelo coordenador.
5. Após confirmação: sudo bash instalar-piloto-rubi.sh --activate 03db2b619a1d54f7537a2063ac372394f1a3e165
6. Se necessário: sudo bash instalar-piloto-rubi.sh --rollback
Expiração da autorização local e servidor 19/12/2026 19:27 BRT. Após o prazo, o binário retorna automaticamente ao legado.
Não modifica o runtime compartilhado, dados, arquivos de configuração, mídia, FFmpeg, serviços fiscais ou Windows.

SHA-256 do tar.gz original: 826214d3e4d058f6612e1cd3fb8e1b02ae69314e49e16d11dffc5c6544928c34
SHA-256 do binário: 9d540bd667dafd426f149355cf64be2e1d522a355c9193a16a5d0a3185760b01
