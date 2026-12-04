# MonitorIA VIP Mosaico · Instalador Windows interno

O workflow **VIP Mosaico Windows · homologação interna** usa um runner Windows hospedado pelo GitHub no repositório privado `BigCorps/MonitorIA`. A versão vem do `AppVersion` do Inno Setup e a fonte é o SHA da `main` selecionado no despacho. Cada versão usa o mesmo workflow.

## Operação

1. Com o workflow registrado na `main`, abra **Actions → VIP Mosaico Windows · homologação interna → Run workflow**, na `main`. O despacho usa a conta `BigCorps` e não tem campos de entrada.
2. Ao concluir, abra o link **Baixar o instalador no Draft privado** no resumo da execução. Baixe `MonitorIA-VIP-Setup.exe` na seção de arquivos do Draft, usando uma conta com permissão de escrita no repositório privado, como `BigCorps`.
3. Execute o EXE no Windows de homologação. A página e o manifesto o identificam como um instalador **sem assinatura digital**, exclusivo para testes internos. A homologação com DVR real continua necessária.

## Verificações automáticas

- Checkout do SHA exato, reserva do Draft privado pela API e rejeição de acesso anônimo antes da compilação. A reserva começa vazia e seu ID é reutilizado após os testes. `workflow_dispatch` é o único gatilho.
- Node fixado, dependências verificadas de `agent-deps-v1`, modelos OCR validados por hash e build C++/WinRT e Inno Setup já usados pelo Mosaico. Testes de imagem, FFmpeg, identidade, diagnóstico, avisos locais e parada exclusiva dos processos VIP durante atualização.
- Instalação e desinstalação descartáveis, hash dos componentes instalados, origem VIP e abertura da interface inicial de seleção de janela sem console Node visível.
- Draft privado identificado pelo SHA, pela execução e pela tentativa. Apenas `MonitorIA-VIP-Setup.exe`, `RELEASE-MANIFEST.json` e `SHA256SUMS.txt` são enviados. O workflow confirma o estado de rascunho, os digests do GitHub, a recusa anônima e o SHA-256 do EXE recuperado pela API autenticada antes de exibir o link. Cada tentativa de upload confere se o arquivo já chegou antes de solicitar novo envio. Se o GitHub deixar um registro vazio em estado `starter`, só esse registro é recuperado. O EXE é o último arquivo enviado. Um novo runner do GitHub usa um Draft separado, preservando as saídas de tentativas anteriores.

O EXE é servido pelo mecanismo existente de GitHub Releases. A distribuição usa `GITHUB_TOKEN` do repositório privado, acessa o asset de dependências no mesmo repositório e mantém o Draft restrito aos colaboradores autorizados pelo GitHub. A retenção é independente da cota de artifacts do Actions. Não há arquivo a extrair, certificado, chave de transferência ou ferramenta de terminal no fluxo de uso. Os workflows históricos de transferência servem como registro das versões anteriores.

Se a conta bloquear o runner privado por faturamento ou cota, o job não chega à compilação. Confirme a disponibilidade do Actions privado antes da primeira campanha. A visibilidade do repositório permanece privada.

## Assinatura comercial

A assinatura é uma campanha separada após autorização comercial e homologação da revisão. O padrão de referência é o SSL.com eSigner já usado pelo Standard e pelo Protect, com o script `scripts/sign-inno-authenticode.ps1` no ambiente privado. A campanha comercial deve qualificar a revisão aprovada, assinar o launcher, o componente nativo, o Setup e o desinstalador do Mosaico, verificar identidade e timestamp Authenticode, e assinar o manifesto com a chave de release já aprovada. O artefato comercial segue o mecanismo de Draft e liberação existentes, com autorização própria para publicação. O workflow interno não tem acesso aos segredos do eSigner.
