# MonitorIA 1.0.5 — distribuição pública (pendente até execução)

O código-fonte permanece em `BigCorps/MonitorIA` **privado**. O repositório
`BigCorps/MonitorIA-Downloads` **público** hospeda apenas os instaladores
Windows 24/7 e Linux assinados/testados já existentes na release privada,
acompanhados dos hashes e materiais de verificação.

## Publicação (sem recompilar e sem Actions artifacts)

1. Na configuração **do repositório privado** `BigCorps/MonitorIA`,
   cadastrar `MONITORIA_DOWNLOADS_PUBLISH_TOKEN` como Actions secret.
   Usar um fine-grained personal access token limitado a
   **somente `BigCorps/MonitorIA-Downloads`**, permissão
   **Contents: Read and write**. Não inserir token neste arquivo, em issue,
   em chat, nem no repositório público.
2. No repositório privado, executar manualmente
   `Actions → Publish MonitorIA 1.0.5 installers publicly → Run workflow`
   na branch main, após o merge do workflow.
3. O workflow baixa os assets oficiais do release privado
   `agent-v1.0.5` usando o `GITHUB_TOKEN` do próprio repositório;
   confere hashes SHA-256 e assinatura Ed25519; publica em
   `BigCorps/MonitorIA-Downloads/releases/tag/agent-v1.0.5` primeiro
   como draft, verifica os digests e depois torna público. Nenhum arquivo
   da Microsoft Store é copiado.
4. Em uma janela anônima, conferir os três arquivos e seus SHA-256.
   **Não promover** a recomendação do site se qualquer asset retornar 404.

## Promoção Vercel — apenas após a release pública estar funcional

A promoção deve atualizar **juntas** as cinco variáveis da Production:

```text
AGENT_RECOMMENDED_VERSION=1.0.5
AGENT_DOWNLOAD_PUBLISHED_VERSION=1.0.5
AGENT_WINDOWS_DOWNLOAD_URL=https://github.com/BigCorps/MonitorIA-Downloads/releases/download/agent-v1.0.5/MonitorIA-Setup.exe
AGENT_LINUX_X64_DOWNLOAD_URL=https://github.com/BigCorps/MonitorIA-Downloads/releases/download/agent-v1.0.5/monitoria-agent-linux-x64.tar.gz
AGENT_LINUX_ARM64_DOWNLOAD_URL=https://github.com/BigCorps/MonitorIA-Downloads/releases/download/agent-v1.0.5/monitoria-agent-linux-arm64.tar.gz
```

A validação no código recusa URLs da release 1.0.5 privada e configurações
parciais. Mantém a validação antiga de 1.0.4 apenas para rollback técnico.
Depois da atualização, testar os redirects HTTP 307 de
`/api/download-agent/{windows,linux-x64,linux-arm64}` e a versão
recomendada no painel.

**Store:** o Blob e a submissão no Microsoft Partner Center seguem inalterados.
**Integridade:** release privado original e arquivos de 1.0.4 intactos.
