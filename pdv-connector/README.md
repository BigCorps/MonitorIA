# MonitorIA PDV Connector — Syndata (fundação experimental)

Escopo: Bom Preço, uma câmera, dois caixas, 24h de teste somente após validação ponta a ponta. Não é um instalador comercial nem uma integração ativa.

## Diagnóstico local assistido
- Confirmar com a Syndata versão do servidor, arquitetura do cliente Firebird, charset, permissões SELECT exclusivas e autorização de acesso. Não usar SYSDBA. Não abrir a porta 3050 à internet nem copiar o FDB em produção.
- Credenciais ficam no computador do estabelecimento. Não enviar senha por chat, logs, argumentos de linha de comando ou GitHub.
- O script firebird_discovery.py lê apenas catálogos do Firebird e versão do motor em transação READ ONLY; não consulta registros de clientes ou vendas. A existência de um usuário Legacy não comprova permissões mínimas. A instalação do driver/fbclient depende da versão/arquitetura homologadas.
- Para Firebird 2.5 avaliar FDB 2.0.3; para Firebird 3+ avaliar firebird-driver com a versão compatível, sem alterar configuração de autenticação do servidor. Versões e dependências devem ser fixadas após verificar o ambiente.
- Com o driver apropriado em ambiente Python isolado, executar em terminal interativo:
  python firebird_discovery.py --driver legacy --host localhost --port 3050 --database ALIAS --user monitoria_read
  (valores ilustrativos; substituir pelos dados locais, nunca inserir a senha na linha de comando).
- O resultado contém somente metadados, mas pode revelar nomes de tabelas internos; compartilhar apenas com equipe autorizada. Validar FKs e índices, obter consultas oficiais e exemplos anonimizados de venda antes de mapear.

## Núcleo local
outbox.py normaliza dados mínimos e mantém checkpoint e fila SQLite persistente na mesma transação. Reprocessamento e revisões são separados por hash; confirmação exige a revisão exata e respeita ordem. O serviço futuro deve usar diretório privado do Windows, ACL dedicada, proteção local de segredos (DPAPI/Credential Manager), limites de armazenamento e backoff. Não habilitar sincronização nem persistir dados reais sem implementar esses controles. Nenhum envio HTTP existe ainda.

## Contrato de integração
O código atual src/pdv-legal/monitoring-sales.ts e shared-counter-policy.ts depende de bindings, inventário autorizado e orçamento da PDV Legal. Não cadastrar a Syndata como uma conexão PDV Legal fictícia. Introduzir identidade de origem explícita e uma ingestão autenticada de escopo organização/estabelecimento/terminal, derivado do pareamento, nunca do corpo. Fazer autorização, idempotência e ordenação de revisões no backend, com confirmação somente após commit. Definir mapeamento de itens/quantidades, pagamentos e cancelamentos parciais após inspeção do esquema; não inferir pagamento por ausência de cancelamento. Preservar a compatibilidade do dashboard, zonas e vídeos com PDV Legal.

## Próximas etapas
1. Receber arquivo Informação BD com senha ocultada, obter versão e acesso local supervisionado.
2. Rodar diagnóstico de metadados, validar SELECT em tabelas autorizadas e mapear vendas/itens/pagamentos/cancelamentos, identificador estável de caixa e data de atualização.
3. Implementar adaptador incremental com cursor composto estável e janela de rechecagem, transações curtas, idempotência e recuperação de revisões tardias; homologar com amostras reais anonimizadas.
4. Implementar serviço Windows independente, pareamento, API de ingestão e vínculo de dois caixas/zonas; reaproveitar padrões do Protect sem modificar Agent congelado.
5. Testar reinício, falhas de conexão, vendas simultâneas e estornos. Só depois compilar, assinar, distribuir e iniciar teste de 24h; não emitir cobrança nem modificar produção nesta fase.

## Testes de fundação
cd pdv-connector
python -m unittest -v test_connector

Testes sintéticos não comprovam conexão real ao Firebird. Sem migrations, sem release, sem mudanças de produção.
