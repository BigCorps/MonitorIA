# Evidências privadas da MonitorIA no R2

Incremento isolado, desativado por padrão. O adaptador não registra rotas, altera filas ou executa migrações. Nenhuma mídia vai para o R2 apenas por incluir estes arquivos. Os buckets da Rubi e da gravação contínua ficam fora deste fluxo.

## Contrato de integração

Use `openEvidenceR2` somente no servidor e encerre a unidade com `close()` em `finally`. Sem habilitação e configuração completas a abertura retorna `null`. O chamador deve distinguir um upload ainda sem destino de uma mídia já gravada no R2. Para esta última, uma falha exige nova tentativa no destino registrado.

- O servidor resolve a permissão vigente, a organização, a unidade, a câmera e o ativo. Para cada gravação, reserve uma geração imutável e registre tamanho, tipo e SHA-256 esperados. Nunca aceite escopo, chave, recibo ou prazo enviados pelo navegador.
- Forneça em `expiresAtMs` o menor prazo aplicável à operação, considerando o ativo, o evento ou comprovante e os direitos atuais. A retenção física e as proteções históricas permanecem no catálogo. O caminho usa a identidade completa do objeto e não determina seu prazo.
- `upload` autoriza PUT binário por até 300 segundos para Agents compatíveis. Exige os cabeçalhos assinados, sem redirecionamento ou multipart. `verify` recebe o ETag e relê o fluxo integral para conferir tamanho e SHA-256. `put` recebe bytes no servidor e já efetua a releitura. Os limites deste primeiro adaptador são 8 MiB por JPEG e 256 MiB por MP4.
- Confirme a autorização e o vínculo no banco antes de promover o recibo verificado. `read` exige esse recibo e gera um GET de até 60 segundos com `If-Match`. O consumidor precisa transmitir o cabeçalho. Evite registrar a URL, que concede acesso temporário. Um player com URL simples precisa de integração própria.
- Não há remoção, varredura ou renovação automática. Uma tentativa duplicada falha sem substituir o original. Conciliar uploads interrompidos e reservar nova geração, quando necessário.

## Escolha do provedor

O chamador deve fornecer a política do servidor a `evidenceDestination`. Na ausência de política, usar `off`. Em `pilot` a autorização de escrita nova é específica por organização, unidade e câmera. O modo `all` também atende novas instalações compatíveis. A capacidade precisa ser conhecida pelo servidor. Clientes antigos continuam com o upload assinado no Supabase. O modo da política só escolhe o destino para novas gravações. Persistir a reserva atomicamente antes de emitir o primeiro URL e exigir a mesma geração em toda nova tentativa.

Na reversão, mudar a política de escrita para `off` e manter o transporte ativo para leituras e reservas R2 anteriores. Dados anteriores à migração requerem identificação explícita de origem no Supabase. Um registro ausente ou inválido não autoriza procurar outro objeto. O resultado desta função não dispensa autorização, recibo e validação de prazo.

## Antes da ativação

1. Provisionar o bucket privado separado `monitoria-evidencias-privadas`, acesso mínimo e configuração exclusiva no servidor. As variáveis usam o prefixo `MONITORIA_EVIDENCE_R2_` com os sufixos `ENABLED` (somente `true` habilita), `BUCKET`, `ACCOUNT_ID`, `ACCESS_KEY_ID` e `SECRET_ACCESS_KEY`.
2. Implementar o catálogo por provedor e geração, a escolha de destino antes da emissão de cada autorização, o suporte simultâneo às leituras antigas e a atualização dos clientes que exigem Supabase ou multipart. Conferir consultas SQL que hoje dependem de `storage.objects`, regras de planos, contabilidade de bytes, galeria e reprodução parcial.
3. Homologar com mídia sintética no R2 real. Verificar conflito de escrita, integridade, reprodução, expiração, proteção de evidências e reversão. Habilitar gradualmente por cliente. Manter a limpeza controlada pelo prazo efetivo e pelas proteções de cada ativo.

## Teste local sem rede

Na raiz do projeto com as dependências existentes, execute `node --import tsx --test test/r2-evidence*.test.ts test/evidence-routing.test.ts`. O SDK oficial assina requisições sintéticas. Os testes simulam a transferência dos bytes.
