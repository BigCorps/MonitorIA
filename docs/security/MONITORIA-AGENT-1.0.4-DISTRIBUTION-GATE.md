# MonitorIA Agent 1.0.4 — fechamento da distribuição

Status: preparação na PR #68; 1.0.3 continua sendo a versão pública. Este documento
não autoriza merge, deploy, alteração de links ou submissão a lojas.

## Assinatura antes da RC

O workflow `Preflight MonitorIA 1.0.4 signing (no build or publish)` executa
somente na feature `feature/agent-v104-hardening`. Não compila instaladores,
não chama eSigner e não publica nada. O push de seu código executa a checagem;
não é necessário registrar esse workflow na main para o gatilho push.

Exige quatro secrets eSigner (`ESIGNER_USERNAME`, `ESIGNER_PASSWORD`,
`ESIGNER_CREDENTIAL_ID`, `ESIGNER_TOTP_SECRET`), o secret
`MONITORIA_AGENT_RELEASE_SIGNING_KEY_B64` (PEM PKCS8 Ed25519 em base64) e a variável
`MONITORIA_AGENT_RELEASE_KEY_SHA256` (SHA256 hexadecimal minúsculo do SPKI DER da
chave pública, 64 caracteres). A checagem não gera nem substitui chaves.

O resultado expõe somente nomes de configurações ausentes ou códigos sanitizados
para chave inválida, algoritmo errado e fingerprint divergente. Sucesso comprova
posse da chave privada Ed25519 e assinatura local; presença de secrets eSigner
não comprova certificado válido, titular correto nem disponibilidade do provedor.
Isso só fica comprovado ao produzir e validar a RC Windows realmente assinada.

A RC manual `Build MonitorIA 1.0.4 Release Candidate (no publish)` usa
`candidate=rc1` e a feature branch. Antes de pedir execução, confirmar o preflight
verde, os gates do mesmo SHA e registro do workflow na branch padrão. Registrar
na main requer autorização específica; não substituir por release pública.

## Windows 24/7 e Microsoft Store

A RC deve conter Windows 24/7 e Desktop Store gerados do mesmo Core 1.0.4.
Store aqui é um instalador Win32 per-user (`MonitorIA-Store-Setup.exe`), sem NT
Service e com consentimento explícito para iniciar com o Windows. O artefato
produzido pelo Actions NÃO significa submissão ou publicação na Microsoft Store.

Antes da submissão autorizada, conferir:
- Setup, uninstaller e executáveis próprios assinados, timestamp e titular esperado.
- Instalação silenciosa sem iniciar UI; upgrade preserva dados e opt-in/opt-out.
- Core informa 1.0.4; edição Store continua sem exigir administrador ou NT Service.
- URL HTTPS imutável do instalador final aprovado, não URL temporária do Actions.
- Configuração e comandos silenciosos da submissão correspondem ao instalador
  aprovado; partir de `docs/MONITORIA-1.0.3-MICROSOFT-STORE-CERTIFICATION.md` e
  atualizar somente versão/pacote/evidências pertinentes à 1.0.4.
- No Partner Center, registrar submissão, resultado de certificação e confirmação
  de disponibilidade antes de anunciar a loja atualizada. Não inventar ID/URL.

Metadados comerciais atuais podem ser reaproveitados do listing 1.0.3; a versão
1.0.4 não adiciona envio direto de Avisos nem integração PDV no aplicativo.

## Linux e conjunto assinado

Conferir x64 e ARM64: instalação e upgrade 1.0.3→1.0.4, serviço e diretório privado,
retenção de câmeras/credenciais/fila/evidências e rollback diagnosticável. `runuser`
e `sudo` são alternativas para executar como usuário de serviço; não exigir sudo
quando runuser já permite operar. Se rollback falhar, preservar o backup para reparo.

Validar o diretório reconstruído com os quatro pacotes, quatro manifests de canal,
RELEASE-CANDIDATE.json, SHA256SUMS.txt e SHA256SUMS.sig usando
`scripts/verify-agent-v104-release.mjs`. A chave pública confiável fica fora desse
diretório; o fingerprint deve vir de canal independente. O verificador recusa
arquivos extras, links simbólicos, metadados alterados e assinatura inválida.

## Liberação final

O próximo passo após RC válida é decisão explícita de integração/publicação e
piloto por instalação conforme `MONITORIA-AGENT-1.0.4-HARDENING-GATE.md`.
Manter links 1.0.3 até o conjunto completo estar publicado e verificado.
Entrega real de Avisos e continuidade com câmeras físicas continuam exigindo
telemetria/piloto automatizado; testes simulados não são homologação física.
Android/TWA é independente e não faz parte desta atualização Windows/Linux.
