# Syndata — hotfix 3.02 (2026-12-14)

## Incidente e homologação local

Na Bom Preço, a coleta parou em 13/12/2026 após a venda 16670 (último recebimento às 12:07). O controle remoto continuava ativo e a fila local não tinha pendências. A investigação mostrou um UnicodeDecodeError no driver moderno Firebird, ao ler PEDITEM.DESCRICAO (charset NONE) da venda 16672, com conexão UTF8. O cursor estava preservado em 16622.

A correção local por consulta alternativa OCTETS, decodificando UTF-8 e depois Windows-1252, retomou a coleta: 19 vendas de domingo e 12 de segunda-feira chegaram ao backend, e a descrição "KIT PANO MICROFIBRA 3 ÚN" foi preservada. A atualização local dos quatro arquivos foi instalada às 10:52, com testes sintéticos de codificação, isolamento e reprocessamento aprovados; o primeiro ciclo real registrou read=True, pending=0 e encoding_reviews=0. Essa evidência não comprova nova falha real de codificação nem o envio de uma nova venda após 3.02.

## Conteúdo a preservar em releases

- syndata_queries.py: mantém a leitura normal; usa OCTETS apenas após UnicodeDecodeError em itens ou descrição de pagamento, sem mudar a conexão nem a vinculação de credenciais.
- syndata_reader.py: isola UnicodeDecodeError nos detalhes de uma venda identificada, usando module_review com encoding_read_error; permite continuar a página e consultar novamente por loja e ID.
- windows_worker.py: tenta uma revisão de codificação por ciclo depois de leitura bem-sucedida, sem fila pendente e com autorização válida.
- windows_child.py: logs sanitizados de leitura/envio e revisões; rotação de 512 KiB com três backups; preserva o permit do Job Object.
- test_syndata_hotfix_302.py: regressões sintéticas. Executar em pdv-connector com python -B -m unittest test_syndata_hotfix_302 e a suíte de integração pertinente.

## Contrato de atualização do Agent 1.1.0

O conector é independente do serviço de câmera. Atualização do Agent/instalador deve usar os arquivos desta main, preservar identidade e DPAPI da conta NT SERVICE\\MonitorIAPdvPilot, pilot.bin, database.bin, control.bin, SQLite, WAL/SHM, cursor, ledger, revisão e fila. Nunca recriar pareamento, apagar fila, avançar cursor artificialmente ou reimportar venda sem autorização. Preservar inicialização do serviço gerenciada pelo Agent (manual no SCM neste cliente), escopo, lease, assinatura, limites de subprocesso e SQL somente leitura. Backup e rollback de arquivos; não reverter o SQLite depois de vendas confirmadas.

## Limites e pendências

A proteção isola erros de codificação nos detalhes de vendas identificadas. Não isola falhas globais de conexão, autenticação, leitura da página de pedidos ou outros erros fiscais. Windows-1252 é uma alternativa para texto legado, não uma detecção universal de charset. Se ambas as decodificações falharem, a venda fica em revisão. O reprocessamento é limitado a ciclos elegíveis; confirmar ausência de starvation e integridade de revisões em produção. Monitoramento central de último ciclo efetivo, cursor, pendências/revisões, atraso fiscal e alertas por horário comercial são trabalho separado. Não alterar a lógica de classificação visual/PDV nesta correção.
