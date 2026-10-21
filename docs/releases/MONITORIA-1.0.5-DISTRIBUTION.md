# MonitorIA Agent 1.0.5 — distribuição oficial, 21/10/2026

## Estado da publicação

- **Release oficial:** https://github.com/BigCorps/MonitorIA/releases/tag/agent-v1.0.5
- **GitHub Actions:** https://github.com/BigCorps/MonitorIA/actions/runs/39621910197 — **success**, 6/6 jobs aprovados.
- **Código:** main SHA `3329ac8d43200819efc98e4e7b37fd5578e57a01`. A tag aponta para o commit da publicação anterior à documentação; confira `RELEASE-MANIFEST.json`.
- **Método de entrega:** Windows e Linux gerados e enviados direto ao GitHub Releases, sem `actions/upload-artifact`; Store reutilizada da release de preparo `store-prep-v1.0.5` com SHA fixado.
- **Segurança:** Windows 24/7 com Authenticode/timestamp + verificação de instalação; Linux x64/ARM64 com instalação/upgrade/reinício `systemd` e preservação do estado; SHA-256 de todos os quatro arquivos; `SHA256SUMS.txt` assinado Ed25519, `RELEASE-PUBLIC-KEY.pem` com fingerprint ancorado.
- **Rollback:** tag `agent-v1.0.4` e seus arquivos preservados. Não apagar.
- **Microsoft Store:** já existe blob versionado e submissão ao Partner Center iniciada; não atualizar o Blob/Store no pacote 24/7.
- **Downloads do site:** *pendentes de confirmação de URLs públicas no Vercel Blob*. O repositório GitHub é privado; links da release podem exigir login. **Não prometer 1.0.5 como download público até que se faça QA anônimo dos URLs do Blob.**

## SHA-256 dos instaladores oficiais

| Plataforma | Nome na release | SHA-256 |
|---|---|---|
| Windows 24/7 x64 | `MonitorIA-Setup.exe` | `ee2fe9e011db027a251063c9584fd3b45e0263fb37412d2b96f30c15c37c7d85` |
| Windows Store x64 | `MonitorIA-Store-Setup.exe` | `bd63a27427ec2ac87601a931ab2f89ca29481af0a0badc16fd1bcecca62d9e6c` |
| Linux x64 | `monitoria-agent-linux-x64.tar.gz` | `d1ae85835e600c7e19443ff10d6e09d0f9d38281e89e9b978590f984029e57e6` |
| Linux ARM64 | `monitoria-agent-linux-arm64.tar.gz` | `c188c711d4d9a61c27ee6427204f5758bb5619c42dc4c4dc42f48371fb948d61` |

## Checklist para colocar no site

1. Baixar os **três** arquivos 24/7/Linux da release usando login BigCorps, sem renomear os arquivos durante verificação.
2. Validar SHA-256 local (Windows `Get-FileHash -Algorithm SHA256`; Linux `sha256sum`).
3. Enviar a um Blob HTTPS **público e versionado 1.0.5**. Não sobrescrever arquivos 1.0.4 ou o instalador Microsoft Store submetido.
4. Conferir download **anônimo** pelo Blob, SHA-256 remoto igual ao original, nomes e tamanhos plausíveis.
5. Só depois configurar os links públicos do Windows/Linux no dashboard e a versão recomendada `1.0.5`. Manter rollback 1.0.4 e flags reversíveis.
6. Não repetir os builds nativos só para fazer upload ao Blob. A compilação foi concluída, assinalada e publicada.

### Status de homologação

Os testes automatizados e o piloto Windows com câmeras reais estão aprovados; **não afirmar QA de campo com câmeras reais no Linux** sem teste específico. O GitHub Release não garante por si só que clientes anônimos consigam acessar um repositório privado. A atualização pública permanece pendente dos Blobs.
