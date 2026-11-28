#!/usr/bin/env bash
#
# Instalador do MonitorIA Agent para Linux.
#
# Versão 1.0.6, com parada controlada, upgrade e rollback automáticos.
# O instalador 1.0.3 em install.sh permanece intocado.
# Equivalente do MonitorIA-Setup.exe. Sem assinatura de código e sem
# SmartScreen: em Linux a confiança vem do canal de distribuição, não de um
# certificado, o que torna esta plataforma bem mais barata de lançar.
#
#   sudo ./install.sh                    instala e pergunta o código
#   sudo ./install.sh --code 12345678    instala e pareia direto
#   sudo ./install.sh --uninstall        remove completamente o MonitorIA

set -euo pipefail

PREFIX="/opt/monitoria"
STATE_DIR="/var/lib/monitoria"
SERVICE_USER="monitoria"
UNIT_NAME="monitoria-agent.service"
UNIT_PATH="/etc/systemd/system/${UNIT_NAME}"
SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

PAIRING_CODE=""
UNINSTALL=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --code) PAIRING_CODE="${2:-}"; shift 2 ;;
    --uninstall) UNINSTALL=1; shift ;;
    *) echo "Opção desconhecida: $1" >&2; exit 2 ;;
  esac
done

die() { echo "Erro: $*" >&2; exit 1; }

# O mesmo caminho de execução deve funcionar também em distribuições mínimas
# sem sudo: o instalador já está sendo executado como root.
run_as_service_user() {
  if command -v runuser >/dev/null 2>&1; then
    runuser -u "$SERVICE_USER" -- "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo -u "$SERVICE_USER" "$@"
  else
    die "Este Linux precisa ter runuser ou sudo para executar o Core."
  fi
}

[[ "$(id -u)" -eq 0 ]] || die "Execute com sudo."
command -v systemctl >/dev/null 2>&1 || die "Este instalador requer systemd."

if [[ "$UNINSTALL" -eq 1 ]]; then
  systemctl stop "$UNIT_NAME" 2>/dev/null || true
  systemctl disable "$UNIT_NAME" 2>/dev/null || true
  rm -f "$UNIT_PATH"
  systemctl daemon-reload
  systemctl reset-failed "$UNIT_NAME" 2>/dev/null || true
  rm -rf "$PREFIX"
  rm -rf "$STATE_DIR"

  if id -u "$SERVICE_USER" >/dev/null 2>&1; then
    userdel "$SERVICE_USER" 2>/dev/null || true
  fi

  echo "MonitorIA removido completamente."
  echo "Uma nova instalação exigirá novo pareamento."
  exit 0
fi

for required in monitoria-agent ffmpeg ffprobe "$UNIT_NAME" lib; do
  [[ -e "${SOURCE_DIR}/${required}" ]] || die "Arquivo ausente no pacote: ${required}"
done

# Rollback versionado: a 1.0.6 NUNCA apaga /var/lib/monitoria no upgrade.
# Mantemos uma cópia integral dos binários/FFmpeg e da unit anterior até
# confirmar que o systemd iniciou o novo Core.
BACKUP_DIR=""
ROLLBACK_ARMED=0
rollback_if_needed() {
  local exit_code=$?
  local restore_failed=0
  if [[ "$ROLLBACK_ARMED" -eq 1 && "$exit_code" -ne 0 && -n "$BACKUP_DIR" ]]; then
    echo "A atualização falhou. Restaurando os binários anteriores." >&2
    # Se não conseguimos parar o serviço, não substituir arquivos em uso.
    if systemctl stop "$UNIT_NAME" >/dev/null 2>&1; then
      if [[ -d "$BACKUP_DIR/monitoria" ]]; then
        if ! rm -rf "$PREFIX" || ! cp -a "$BACKUP_DIR/monitoria" "$PREFIX"; then
          restore_failed=1
        fi
      else
        restore_failed=1
      fi
      if [[ -f "$BACKUP_DIR/unit" ]]; then
        cp -a "$BACKUP_DIR/unit" "$UNIT_PATH" || restore_failed=1
      fi
      systemctl daemon-reload || restore_failed=1
      if [[ "$restore_failed" -eq 0 ]]; then
        if systemctl start "$UNIT_NAME"; then
          # Type=simple pode aceitar o start antes de o Core abrir o IPC.
          # Não descartar a última cópia recuperável durante crash/restart.
          local recovered=0
          for _ in $(seq 1 40); do
            if systemctl is-active --quiet "$UNIT_NAME" &&
                run_as_service_user "$PREFIX/monitoria-agent" status >/dev/null 2>&1; then
              recovered=1
              break
            fi
            sleep 0.5
          done
          [[ "$recovered" -eq 1 ]] || restore_failed=1
        else
          restore_failed=1
        fi
      fi
    else
      restore_failed=1
    fi
    if [[ "$restore_failed" -ne 0 ]]; then
      echo "A restauração automática não foi concluída. Backup preservado em: $BACKUP_DIR" >&2
      return "$exit_code"
    fi
  fi
  if [[ -n "$BACKUP_DIR" ]]; then
    rm -rf "$BACKUP_DIR"
  fi
}

trap rollback_if_needed EXIT

if [[ -x "$PREFIX/monitoria-agent" ]]; then
  BACKUP_DIR="$(mktemp -d /tmp/monitoria-106-upgrade.XXXXXXXX)"
  chmod 0700 "$BACKUP_DIR"
  cp -a "$PREFIX" "$BACKUP_DIR/monitoria"
  if [[ -f "$UNIT_PATH" ]]; then
    cp -a "$UNIT_PATH" "$BACKUP_DIR/unit"
  fi
  ROLLBACK_ARMED=1
fi

# O install -m não deve sobrescrever um executável ainda mapeado por um
# processo antigo. Uma instalação da 1.0.3 pode estar ativa no systemd.
if systemctl is-active --quiet "$UNIT_NAME"; then
  systemctl stop "$UNIT_NAME" || die "Não foi possível parar o Agent antigo."
fi

# Usuário de sistema sem shell e sem home: o serviço não precisa de nenhum
# dos dois, e negar por padrão limita o estrago de uma falha.
if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER"
  echo "Usuário de serviço ${SERVICE_USER} criado."
fi

echo "Instalando em ${PREFIX}..."
install -d -m 0755 "$PREFIX" "${PREFIX}/ffmpeg" "${PREFIX}/ffmpeg/lib"
install -m 0755 "${SOURCE_DIR}/monitoria-agent" "${PREFIX}/monitoria-agent"
if [[ -f "${SOURCE_DIR}/mediamtx" ]]; then
  install -m 0755 "${SOURCE_DIR}/mediamtx" "${PREFIX}/mediamtx"
  install -m 0644 "${SOURCE_DIR}/MEDIAMTX-LICENSE.txt" "${PREFIX}/MEDIAMTX-LICENSE.txt"
fi
install -m 0755 "${SOURCE_DIR}/ffmpeg" "${PREFIX}/ffmpeg/ffmpeg"
install -m 0755 "${SOURCE_DIR}/ffprobe" "${PREFIX}/ffmpeg/ffprobe"
cp -a "${SOURCE_DIR}/lib/." "${PREFIX}/ffmpeg/lib/"
chmod -R a+rX "${PREFIX}/ffmpeg/lib"

for extra in LICENSE.txt FFMPEG-ORIGEM.txt; do
  [[ -f "${SOURCE_DIR}/${extra}" ]] && install -m 0644 "${SOURCE_DIR}/${extra}" "${PREFIX}/ffmpeg/${extra}"
done

install -d -m 0700 -o "$SERVICE_USER" -g "$SERVICE_USER" "$STATE_DIR"

install -m 0644 "${SOURCE_DIR}/${UNIT_NAME}" "$UNIT_PATH"
systemctl daemon-reload
systemctl enable "$UNIT_NAME" >/dev/null
# Forçar start/restart mesmo quando a unit já existia antes do upgrade.
systemctl restart "$UNIT_NAME" || die "Falha ao iniciar o Agent."

# O serviço precisa estar no ar antes do pareamento: quem pareia é ele, pelo
# canal local. O instalador só repassa o código.
for _ in $(seq 1 20); do
  systemctl is-active --quiet "$UNIT_NAME" && break
  sleep 0.5
done

systemctl is-active --quiet "$UNIT_NAME" ||
  die "O serviço não iniciou. Veja: journalctl -u ${UNIT_NAME} -n 50"

# 'active' no systemd não significa que o Core chegou a abrir o IPC.
# Exigir um diagnóstico válido impede concluir sucesso com um binário que
# entra em loop de crash/restart. Teste sem câmeras e sem rede também funciona.
STATUS_READY=0
for _ in $(seq 1 40); do
  if run_as_service_user "$PREFIX/monitoria-agent" status >/dev/null 2>&1; then
    STATUS_READY=1
    break
  fi
  sleep 0.5
done
[[ "$STATUS_READY" -eq 1 ]] ||
  die "O novo Agent não respondeu ao diagnóstico. Restaurando a versão anterior."

# Liberação do rollback somente após a confirmação do Core v1.0.6.
ROLLBACK_ARMED=0
echo "Serviço ativo e diagnóstico confirmado."

if [[ -z "$PAIRING_CODE" ]]; then
  echo
  echo "Abra a câmera no painel do MonitorIA e gere o código de pareamento."
  echo "Ele vale 15 minutos. Deixe em branco para parear depois."
  read -r -p "Código de pareamento: " PAIRING_CODE || true
fi

SERVICE_COMMAND="runuser -u ${SERVICE_USER} --"
if ! command -v runuser >/dev/null 2>&1; then
  SERVICE_COMMAND="sudo -u ${SERVICE_USER}"
fi

if [[ -z "$PAIRING_CODE" ]]; then
  echo
  echo "Instalado e aguardando pareamento. Quando tiver o código:"
  echo "  ${SERVICE_COMMAND} ${PREFIX}/monitoria-agent pair --code SEUCODIGO"
  exit 0
fi

if run_as_service_user "${PREFIX}/monitoria-agent" pair --code "$PAIRING_CODE"; then
  echo
  echo "Pareado. Para localizar as câmeras da rede:"
  echo "  ${SERVICE_COMMAND} ${PREFIX}/monitoria-agent discover"
else
  # Falha de pareamento não desfaz a instalação: o serviço está no ar e o
  # lojista tenta de novo sem repetir o download.
  echo
  echo "O pareamento falhou — código expirado ou sem internet." >&2
  echo "O MonitorIA está instalado. Tente de novo com:" >&2
  echo "  ${SERVICE_COMMAND} ${PREFIX}/monitoria-agent pair --code SEUCODIGO" >&2
  exit 1
fi
