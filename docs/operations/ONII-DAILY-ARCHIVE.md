# Onii — preservação diária e recuperação automática

A importação autorizada do Excel/CSV do dia encerrado segue utilizando
`import_onii_daily_sales`. O módulo fiscal e a câmera devem existir e estar
vinculados a uma única zona/terminal. Somente módulos Onii explicitamente
configurados com `config.oniiDailyArchive` usam a nova recuperação. A configuração
contém versão 1, SHA-256 de uma credencial aleatória exclusiva de 32 bytes,
data inicial e ID da câmera. Nunca registrar a credencial em logs ou no Git.

O serviço Linux separado lê o buffer existente a cada 10 segundos, copia apenas
segmentos fechados e estáveis, preservando mtime e bytes; não modifica o Agent,
MediaMTX, buffer de origem nem a captura de outras câmeras. O diretório privado
de armazenamento deve estar no volume do host (não no volume de 6 GiB da
instalação), com 24 GiB de teto, 20 GiB livres reservados ao host e janela móvel
de 72 horas. Se faltar espaço, a rotina registra a limitação sem remover
segmentos recentes para abrir espaço. Não altera a retenção contratada no Storage.
A autorização do backend é renovada a cada dois minutos, expira localmente em
cinco minutos sem confirmação e deve estar dentro do entitlement vigente.

Quando houver arquivo fiscal importado, o serviço consulta os últimos três dias
encerrados desde a data inicial (horário de São Paulo), prepara os clipes
elegíveis, faz upload assinado diretamente ao Storage e confirma o SHA-256.
O worker existente de evidências e as revisões sequenciais realizam a análise
normal. Falhas são tentadas novamente; não se criam datas, vídeos ou contagens
fictícias. Janelas incompletas, fora do período ou na fronteira do dia são recusadas.
No fluxo diário, janelas íntegras contendo outras transações são recuperadas
como gravação contextual do horário informado (sem atribuir uma contagem ou
divergência automática a um recibo incerto). A galeria e o vídeo continuam
disponíveis; o fluxo de análise automática das vendas isoladas permanece
inalterado. Os registros fiscais válidos continuam no painel.
A retenção local não garante recuperação de vídeo anterior à ativação.
Durante uma transição de vigência, preservar a captura e verificar que o
entitlement e o histórico de cobertura autorizam as janelas do último dia;
não liberar retroativamente períodos não contratados.

## Implantação

Usar os scripts fixados por SHA-256, credencial root-only já provisionada e
`systemd` persistente. Parâmetros da instalação: caminho do buffer da câmera
fiscal, caminho privado do arquivo no disco host, chave local, caminho do helper
`monitoria-onii-archive-recovery-v1.py` e hostname Supabase. Usar Restart=always,
RestartSec=10, UMask=0077, Nice=10 e PrivateTmp=true. Confirmar o filesystem de
destino e não utilizar diretório público, nem pasta de mídia de outro cliente.
A chave é limitada à câmera vinculada; a configuração pode ser revogada via
remoção do objeto `oniiDailyArchive` daquele módulo.

## Operação

Acompanhar `journalctl -u monitoria-onii-daily.service`:
`PRESERVACAO` indica segmentos, espaço, autorização e limite; `DIA` indica
vendas fiscais, janelas elegíveis, vídeos prontos e pendências; `RESULTADO`
registra confirmações, lacunas e falhas sem identificadores de vendas.
A primeira execução real precisa confirmar a autorização e o crescimento
do arquivo. Após a primeira importação, conferir clipes e análise no painel.
Em caso de rollback, parar/desabilitar apenas o serviço novo e revogar o
objeto no módulo; não apagar o arquivo ou os recibos já publicados.

## Recuperador v2 — 19/12/2026

A v1 permanece imutável para rollback. Instalar o par `monitoria-onii-daily-v2.py`
+ `monitoria-onii-archive-recovery-v2.py`, com hashes verificados e o mesmo
serviço systemd, caminhos, credencial, origem e arquivo privado. Não reiniciar
Agent/MediaMTX; a troca do serviço de cópia é recuperável pelo buffer original.
Não alterar retenção, orçamento, permissões ou autorização para esta atualização.

A causa observada na primeira importação real foi um MP4 de 135,9 s para uma
janela de 140 s (fora da tolerância de 3 s), apesar de a sequência de segmentos
passar nas verificações. A recodificação inicial com passthrough apresentou
DTS repetido. A recuperação direcionada com VFR, timebase 1:90000 e sem
quadros B produziu 137,78 s, na resolução original, com decodificação integral
validada e confirmação no backend. O fallback v2 reproduz essa estratégia:
primeiro tenta cópia original; só recodifica se a montagem/validação falhar
**depois** das verificações originais de cobertura. Não estica timestamps,
preenche lacunas ou repete quadros. Mantém a tolerância original, valida tamanho,
resolução e decodificação da alternativa antes do claim/upload. Erros de
cobertura continuam pendentes, não entram no fallback. O trabalho alternativo
é sequencial, com dois threads de codificação, sem nova chamada de IA.

`RESULTADO` distingue `JANELAS_INCOMPLETAS`, `FALHAS_MIDIA`, `FALHAS`
(transferência), `RECODIFICADOS`, `MOTIVOS` e `MOTIVOS_COPIA` (agregados por
ciclo, sem chaves, URLs, IDs de vendas, stderr ou caminhos). Autorização é
revalidada antes de solicitar o claim após uma montagem demorada. Não é
recuperação histórica no DVR, alerta externo ou análise individual de compras
sobrepostas. Conferir a versão 2 no journal, crescimento do arquivo e a
próxima importação real. Se necessário, restaurar o par v1 verificado e
reiniciar somente `monitoria-onii-daily.service`, mantendo o arquivo intacto.
