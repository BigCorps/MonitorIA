# MonitorIA Agent 1.0.5 — distribuição oficial, 21/10/2026

## Estado da publicação

- **Release oficial:** https://github.com/BigCorps/MonitorIA/releases/tag/agent-v1.0.5
- **GitHub Actions:** https://github.com/BigCorps/MonitorIA/actions/runs/39621910197 — **success**, 6/6 jobs aprovados.
- **Código:** main SHA `3329ac8d43200819efc98e4e7b37fd5578e57a01`. A tag aponta para o commit da publicação anterior à documentação; confira `RELEASE-MANIFEST.json`.
- **Método de entrega:** Windows e Linux gerados e enviados direto ao GitHub Releases, sem `actions/upload-artifact`; Store reutilizada da release de preparo `store-prep-v1.0.5` com SHA fixado.
- **Segurança:** Windows 24/7 com Authenticode/timestamp + verificação de instalação; Linux x64/ARM64 com instalação/upgrade/reinício `systemd` e preservação do estado; SHA-256 de todos os quatro arquivos; `SHA256SUMS.txt` assinado Ed25519, `RELEASE-PUBLIC-KEY.pem` com fingerprint ancorado.
- **Rollback:** tag `agent-v1.0.4` e seus arquivos preservados. Não apagar.
- **Microsoft Store:** já existe blob versionado e submissão ao Partner Center iniciada; não atualizar o Blob/Store no pacote 24/7.
- **Downloads do site:** atualização preparada em branch isolada, **sem merge na `main` nem alteração de produção Vercel**. Windows e Linux permanecem no GitHub Releases, sem Blob. A Store mantém seu Blob exclusivo já submetido à Microsoft.
- **Versão recomendada/publicada:** promoção exige duas flags coerentes e os três URLs exatos de `agent-v1.0.5`. Se faltar um URL ou as versões divergirem, o download falha fechado; o conjunto anterior 1.0.4 continua suportado.
- **Repositório privado:** a API autenticada confirma assets/hashes, mas não comprova que um cliente sem login possa baixar. Verificar acesso anônimo antes da promoção pública; se bloqueado, informar antes de distribuir.

## SHA-256 dos instaladores oficiais

| Plataforma | Nome na release | SHA-256 |
|---|---|---|
| Windows 24/7 x64 | `MonitorIA-Setup.exe` | `ee2fe9e011db027a251063c9584fd3b45e0263fb37412d2b96f30c15c37c7d85` |
| Windows Store x64 | `MonitorIA-Store-Setup.exe` | `bd63a27427ec2ac87601a931ab2f89ca29481af0a0badc16fd1bcecca62d9e6c` |
| Linux x64 | `monitoria-agent-linux-x64.tar.gz` | `d1ae85835e600c7e19443ff10d6e09d0f9d38281e89e9b978590f984029e57e6` |
| Linux ARM64 | `monitoria-agent-linux-arm64.tar.gz` | `c188c711d4d9a61c27ee6427204f5758bb5619c42dc4c4dc42f48371fb948d61` |

## Checklist de publicação — executar somente após autorização do usuário

1. Confirmar `agent-v1.0.5` e SHA256 dos três binários Windows 24/7, Linux x64, Linux ARM64 sem recompilar ou enviar para o Blob.
2. Testar os três URLs em ambiente anônimo **sem login GitHub**. O repositório é privado. Se o download exigir autenticação, interromper a liberação pública e informar o bloqueio.
3. Aguardar o outro agente encerrar o trabalho na `main`; atualizar/revisar a branch e repetir validações antes do merge.
4. Depois da autorização explícita de merge, conferir deploy e promover **juntas** as cinco variáveis Vercel Production:
   - `AGENT_RECOMMENDED_VERSION=1.0.5`
   - `AGENT_DOWNLOAD_PUBLISHED_VERSION=1.0.5`
   - `AGENT_WINDOWS_DOWNLOAD_URL=https://github.com/BigCorps/MonitorIA/releases/download/agent-v1.0.5/MonitorIA-Setup.exe`
   - `AGENT_LINUX_X64_DOWNLOAD_URL=https://github.com/BigCorps/MonitorIA/releases/download/agent-v1.0.5/monitoria-agent-linux-x64.tar.gz`
   - `AGENT_LINUX_ARM64_DOWNLOAD_URL=https://github.com/BigCorps/MonitorIA/releases/download/agent-v1.0.5/monitoria-agent-linux-arm64.tar.gz`
5. Validar rotas públicas `/api/download-agent/windows`, `/api/download-agent/linux-x64`, `/api/download-agent/linux-arm64` e as rotas autenticadas `/api/installer/{platform}` com HTTPS 307. Dashboard deve anunciar exatamente a versão baixada.
6. Rollback: restaurar os cinco valores antigos para 1.0.4 e redeploy anterior, preservando `agent-v1.0.4`; não alterar a submissão da Microsoft Store nem a instalação dos clientes.

### Estado de homologação

Windows 1.0.5 passou pelo piloto real, os testes Linux x64/ARM64 automatizados foram aprovados. **Não afirmar QA de campo com câmeras Linux sem teste real.** A liberação do site está pendente de autorização, verificação final da `main` e teste anônimo dos links do GitHub Releases.
