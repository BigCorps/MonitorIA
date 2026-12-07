# MonitorIA PDV Connector — Syndata (fundação experimental)

Escopo: Bom Preço, uma câmera, dois caixas, 24h de teste somente após validação ponta a ponta. Não é um instalador comercial nem uma integração ativa.

## Experiência obrigatória da versão 1.0.0: somente código

O cliente instala o conector, abre a tela de vinculação e informa somente um código descartável gerado no painel da MonitorIA. Após vincular, exibir "Conta vinculada — aguardando configuração pela equipe da MonitorIA". A instalação não começa a ler vendas automaticamente. Não pedir IP, porta, usuário Firebird, senha, tabelas ou caixas na experiência normal.

A equipe autorizada configura a integração pelo painel interno: estabelecimento, fornecedor, endereço local, alias, versão/driver, frequência, dois terminais e respectivas zonas de uma câmera. O cliente vê estados simples, não informações técnicas. Internamente: diagnóstico de conexão e última venda/último envio, fila pendente, pausa/retomada, reinício controlado e atualização assinada. Não oferecer terminal remoto, SQL arbitrário nem execução genérica de comandos. Reinício e atualização precisam de ações específicas autenticadas, auditadas e idempotentes; ainda não implementados.

O código de pareamento PDV deve ser separado do código Agent de câmera, de uso único, validade curta, escopo organização/local e limite de tentativas; emissão exclusiva por administrador autorizado. O backend deriva escopo do código consumido atomicamente, não de dados enviados pelo cliente. Token específico do conector, revogável, hash no servidor; vault Windows protegido (DPAPI/Credential Manager e ACL de serviço), sem token ou senha em logs. Implementar recuperação idempotente caso a resposta de pareamento seja perdida. Não reutilizar diretamente consume_agent_pairing_code.

As credenciais Firebird entram uma única vez por técnico autorizado, no próprio computador (por exemplo, AnyDesk), em interface restrita. Não inserir senha em chat, dashboard, tabela de configuração ou comandos. Para eliminar o acesso remoto inicial em uma versão posterior, implementar provisionamento cifrado ponta a ponta para a chave da instalação, com auditoria, expiração, rotação e sem capacidade de recuperar o segredo do painel. Até homologar esse mecanismo, a configuração inicial da senha permanece local; o cliente não precisa digitá-la se o técnico realizar o procedimento.

control.py e pairing.py são a fundação local executável do contrato (transporte e vault injetados, ainda sem implementação real). Configuração com revisão monotônica e escopo fixo, autorização de curta duração, pausa e falha fechada; lista estrita de campos, host local, um máximo de dois terminais e uma câmera no piloto. Não aceita SQL, senhas ou comandos livres. A configuração precisa ser persistida atomicamente antes dos efeitos, e o servidor deve validar propriedade da câmera/zona/terminal. Na falta de autorização renovada, suspender novas leituras; manter fila pendente local e retomar após reconexão autorizada. Status "ready" não equivale a conexão testada nem vendas sincronizadas.

Pendências: API dedicada de pareamento e controle, persistência segura, transporte autenticado, UI Windows, painel interno, heartbeat/diagnóstico, ingestão e adaptador Syndata. Não expor nem ativar rotas em produção nesta fase. Não iniciar as 24h até validar câmera e vendas dos dois caixas.

## Diagnóstico local assistido
- Confirmar com a Syndata versão do servidor, arquitetura do cliente Firebird, charset, permissões SELECT exclusivas e autorização de acesso. Não usar SYSDBA. Não abrir a porta configurada do Firebird à internet nem copiar o FDB em produção.
- Credenciais ficam no computador do estabelecimento. Não enviar senha por chat, logs, argumentos de linha de comando ou GitHub.
- O script firebird_discovery.py lê apenas catálogos do Firebird e versão do motor em transação READ ONLY; não consulta registros de clientes ou vendas. A existência de um usuário Legacy não comprova permissões mínimas. A instalação do driver/fbclient depende da versão/arquitetura homologadas.
- Para Firebird 2.5 avaliar FDB 2.0.3; para Firebird 3+ avaliar firebird-driver com a versão compatível, sem alterar configuração de autenticação do servidor. Versões e dependências devem ser fixadas após verificar o ambiente.
- Com o driver apropriado em ambiente Python isolado, executar em terminal interativo:
  python firebird_discovery.py --driver legacy --host localhost --port 3050 --database ALIAS --user monitoria_read
  (valores ilustrativos; substituir pelos dados locais, nunca inserir a senha na linha de comando).
- O resultado contém somente metadados, mas pode revelar nomes de tabelas internos; compartilhar apenas com equipe autorizada. Validar FKs e índices, obter consultas oficiais e exemplos anonimizados de venda antes de mapear.

### Diagnóstico sem instalar Python (IBExpert)
Quando o cliente já dispõe de IBExpert e conexão registrada, usar a conta de integração autorizada com acesso mínimo, confirmar que a sessão é somente leitura e abrir o editor SQL. Executar firebird_schema_export.sql como uma única consulta SELECT. Exportar a grade completa em CSV com cabeçalhos, sem registros de vendas ou credenciais. A consulta inclui campos, tipos, índices e chaves referenciadas. Conferir o retorno antes de definir o adaptador. O nome de uma conexão registrada no IBExpert não é necessariamente um alias do Firebird. Para o driver moderno, usar Firebird 3+ com fbclient compatível; autenticação Legacy é uma configuração a validar, não razão para alterar a segurança do servidor. Não abrir porta externa. Não copiar o FDB.

## Núcleo local
outbox.py normaliza dados mínimos e mantém checkpoint e fila SQLite persistente na mesma transação. Reprocessamento e revisões são separados por hash; confirmação exige a revisão exata e respeita ordem. O serviço futuro deve usar diretório privado do Windows, ACL dedicada, proteção local de segredos (DPAPI/Credential Manager), limites de armazenamento e backoff. Não habilitar sincronização nem persistir dados reais sem implementar esses controles. Nenhum envio HTTP existe ainda.

## Contrato de integração
O código atual src/pdv-legal/monitoring-sales.ts e shared-counter-policy.ts depende de bindings, inventário autorizado e orçamento da PDV Legal. Não cadastrar a Syndata como uma conexão PDV Legal fictícia. Introduzir identidade de origem explícita e uma ingestão autenticada de escopo organização/estabelecimento/terminal, derivado do pareamento, nunca do corpo. Fazer autorização, idempotência e ordenação de revisões no backend, com confirmação somente após commit. Definir mapeamento de itens/quantidades, pagamentos e cancelamentos parciais após inspeção do esquema; não inferir pagamento por ausência de cancelamento. Preservar a compatibilidade do dashboard, zonas e vídeos com PDV Legal.

## Próximas etapas
1. Informações de conexão recebidas: Firebird 3.0 com porta personalizada. Não persistir endereço, caminho real, conta ou senha do cliente no repositório. Confirmar host, charset, fbclient e permissões no acesso local supervisionado.
2. Rodar diagnóstico de metadados, validar SELECT em tabelas autorizadas e mapear vendas/itens/pagamentos/cancelamentos, identificador estável de caixa e data de atualização.
3. Implementar adaptador incremental com cursor composto estável e janela de rechecagem, transações curtas, idempotência e recuperação de revisões tardias; homologar com amostras reais anonimizadas.
4. Implementar serviço Windows independente, pareamento, API de ingestão e vínculo de dois caixas/zonas; reaproveitar padrões do Protect sem modificar Agent congelado.
5. Testar reinício, falhas de conexão, vendas simultâneas e estornos. Só depois compilar, assinar, distribuir e iniciar teste de 24h; não emitir cobrança nem modificar produção nesta fase.

## Testes de fundação
cd pdv-connector
python -m unittest -v test_connector test_control test_pairing

Testes sintéticos não comprovam conexão real ao Firebird. Sem migrations, sem release, sem mudanças de produção.
