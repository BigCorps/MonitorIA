# Pacote PDV diagnóstico — 29/10/2026

Fonte compilada: b0136683ea9ba6d8fcce61ae5ce585545d3f0937 (feature/pdv-integration-agent).
Build Windows aprovado: https://github.com/BigCorps/MonitorIA/actions/runs/40868863727
Transferência aprovada: https://github.com/BigCorps/MonitorIA/actions/runs/40870376602
Pacote Downloads (draft, requer acesso de colaborador): https://github.com/BigCorps/MonitorIA-Downloads/releases/tag/untagged-0724b23a7441270e06de

Arquivo: MonitorIA-PDV-Pilot-1.0.6-b0136683ea9b.exe
SHA-256: bfde844b06c9f189c7facf7781e4b45f2a877be32a8adf950f167b41e00c64ca
Validade de distribuição/verificação: até 05/11/2026 11:57:49 UTC. Não desliga o serviço instalado.

69 testes Windows aprovados (6 do pacote + 63 PDV/regressões comuns).
Core, Setup e uninstaller com Authenticode/timestamp e publicador compatível.
Upgrade real da 1.0.5 aprovado; dados locais preservados; serviço ativo.
Readiness no runner não pareado: exit=2, serviceVariantConfirmed=true, status=blocked (esperado).
Downloads conferido por digest e download dos cinco assets pelo runner.
Não foi possível anexar o EXE localmente pelo navegador deste ambiente; usar o draft autorizado.

Correções desta rodada: testes toleram CRLF; fixture de decodificador compilada no Windows; limpeza aguarda liberação do arquivo; CI aceita exit=2 apenas após verificar todos os gates; cópia privada de recuperação antes do teste de upgrade. A cópia de recuperação não é para distribuição.
Nenhuma mudança na main, Store, canal oficial, secrets, configurações de produção ou migrations.

## Uso

Baixar os cinco arquivos do draft com a conta autorizada, verificar o pacote com Verify-PdvPilotPackage.ps1 e enviar os arquivos ao responsável pelo piloto. Não enviar link do draft ao cliente sem acesso. Não desinstalar o Agent anterior: atualizar com o instalador assinado.
O procedimento público README acompanha o pacote.

## Limites

Status: aguardando homologação real.
Pacote diagnóstico, não conciliação automática homologada. Backend temporal, gates e vínculos autorizados câmera/terminal/zona ainda precisam de ativação operacional. O instalador sozinho não ativa esses recursos.
Sem câmera real conectada/observações não há medição de precisão, latência de venda ou custo de IA do cliente. Custos de CI/assinatura não foram quantificados. Não inferir precisão ou custos comerciais dos testes sintéticos.
