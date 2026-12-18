#!/usr/bin/env bash
# MonitorIA - Phase 2C. One existing GERAL - Rubi service only.
# Staging is non-disruptive; activation requires the qualified web release.
set -Eeuo pipefail
umask 077
SERVICE='monitoria-cloud-agent-99ac93a0-225a-4b82-a0b9-b83758532e8d.service'
OLD='/opt/monitoria-cloud/agent-cloud-link-782dd740/monitoria-agent'
OLD_HASH='782dd74064a8c6f92bc49f87e9f35b6acd0d2b867d45ba3e5f6c80fe4f147eab'
DIR='/opt/monitoria-cloud/agent-phase2c-d1f16299-rubi'
BIN="$DIR/monitoria-agent"
NEW_HASH='9d540bd667dafd426f149355cf64be2e1d522a355c9193a16a5d0a3185760b01'
SOURCE='d1f16299ba79a0683ab0522413654bd7aeeb6f82'
WEB_SHA='03db2b619a1d54f7537a2063ac372394f1a3e165'
EXPIRY='2026-12-19T22:27:53.754Z'
SCOPE='{"organizationId":"cfb8a0b6-795b-4e52-a655-e3650a0ac1be","cameraId":"c9570ebd-f239-4720-b7fc-21d98333626d","agentId":"52ea6334-d096-4991-b30e-f9050cd32a4a","storageOrigin":"https://xwejfayeackbrilipgrj.supabase.co","expiresAt":"2026-12-19T22:27:53.754Z"}'
DROP_DIR="/etc/systemd/system/$SERVICE.d"
DROP="$DROP_DIR/99-phase2c-rubi.conf"
HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
action=${1:-}
fail(){ echo "ABORTADO: $*" >&2; exit 1; }
hash(){ sha256sum "$1" | cut -d' ' -f1; }
pid(){ systemctl show "$SERVICE" --no-pager -p MainPID --value; }
active_path(){ local p; p="$(pid)"; [[ "$p" =~ ^[1-9][0-9]*$ ]] || return 1; readlink -f "/proc/$p/exe"; }
verify_old(){
 systemctl is-active --quiet "$SERVICE" || fail 'serviço não está ativo'
 [[ "$(active_path)" == "$OLD" && "$(hash "$OLD")" == "$OLD_HASH" ]] || fail 'runtime de origem divergiu; não substituir'
 [[ "$(systemctl show "$SERVICE" --no-pager -p DropInPaths --value)" == "" ]] || fail 'já existe drop-in; revisar antes'
 [[ "$(systemctl show "$SERVICE" --no-pager -p ExecStart --value)" == *"$OLD service"* ]] || fail 'ExecStart original inesperado'
}
expected_drop(){
 printf '[Service]\nExecStart=\nExecStart=%s service\nEnvironment="MONITORIA_DIRECT_EVENT_PILOT_ENABLED=1"\nEnvironment=\x27MONITORIA_DIRECT_EVENT_PILOT_SCOPE=%s\x27\n' "$BIN" "$SCOPE"
}
[[ "$EUID" -eq 0 ]] || fail 'executar com sudo'
[[ "$(uname -m)" == x86_64 ]] || fail 'somente Linux x64'
case "$action" in
 --stage)
   verify_old
   [[ -f "$HERE/monitoria-agent" && ! -L "$HERE/monitoria-agent" ]] || fail 'binário do pacote ausente'
   [[ "$(hash "$HERE/monitoria-agent")" == "$NEW_HASH" && "$(cat "$HERE/SOURCE-COMMIT.txt")" == "$SOURCE" ]] || fail 'SHA/source divergente'
   [[ ! -L "$DIR" && ! -L "$BIN" ]] || fail 'destino symlink'
   if [[ -e "$BIN" ]]; then
      [[ -f "$BIN" && "$(hash "$BIN")" == "$NEW_HASH" && "$(stat -c %u "$BIN")" == 0 ]] || fail 'destino já existe com conteúdo diferente'
   else
      install -d -o root -g root -m 0755 "$DIR"
      install -o root -g root -m 0755 "$HERE/monitoria-agent" "$BIN"
   fi
   home="$(mktemp -d /var/tmp/monitoria-rubi-selftest.XXXXXXXX)"
   trap 'rm -rf -- "$home"' EXIT
   chown nobody:nogroup "$home"
   runuser -u nobody -- env -i HOME="$home" MONITORIA_CONFIG_DIR="$home" PATH=/usr/bin:/bin timeout 60 "$BIN" self-test
   verify_old
   echo "STAGED OK; origem permanece ativa; nenhum restart. SHA $NEW_HASH"
   ;;
 --activate)
   [[ "${2:-}" == "$WEB_SHA" ]] || fail 'requer SHA web confirmado publicado pelo coordenador 2B'
   now=$(date -u +%s); end=$(date -u -d "$EXPIRY" +%s)
   ((end>now && end-now<=172800)) || fail 'prazo do piloto inválido/expirado'
   verify_old
   [[ -x "$BIN" && ! -L "$BIN" && "$(hash "$BIN")" == "$NEW_HASH" && "$(stat -c %u "$BIN")" == 0 ]] || fail 'staging incorreto'
   [[ ! -L "$DROP_DIR" && ! -e "$DROP" ]] || fail 'drop-in inesperado'
   p="$(pid)"
   code="$(nsenter -t "$p" -m -n -- curl -sS --max-time 10 -o /dev/null -w '%{http_code}' https://xwejfayeackbrilipgrj.supabase.co/storage/v1/status)"
   [[ "$code" == 200 ]] || fail 'Storage não alcançável na rede isolada'
   applied=0
   rollback_on_error(){
      rc=$?
      if [[ "$applied" == 1 ]]; then
        echo 'Falha: revertendo somente drop-in da Rubi' >&2
        if [[ -f "$DROP" ]] && cmp -s "$DROP" <(expected_drop); then
           rm -f -- "$DROP"
           systemctl daemon-reload
           systemctl restart "$SERVICE" || true
           systemctl is-active --quiet "$SERVICE" && echo 'Runtime original ativo' || echo 'ALERTA: verificar serviço' >&2
        fi
      fi
      exit "$rc"
   }
   trap rollback_on_error ERR
   install -d -o root -g root -m 0755 "$DROP_DIR"
   tmp="$(mktemp "$DROP_DIR/.phase2c.XXXXXXXX")"
   expected_drop > "$tmp"
   chmod 0644 "$tmp"
   mv -T -- "$tmp" "$DROP"
   applied=1
   systemctl daemon-reload
   systemctl restart "$SERVICE"
   sleep 18
   systemctl is-active --quiet "$SERVICE"
   [[ "$(active_path)" == "$BIN" ]]
   [[ "$(hash "/proc/$(pid)/exe")" == "$NEW_HASH" ]]
   applied=0
   trap - ERR
   echo "PILOT ACTIVE: serviço exclusivo, expira $EXPIRY. Nenhum outro serviço reiniciado."
   ;;
 --rollback)
   [[ -f "$DROP" && ! -L "$DROP" ]] || fail 'drop-in do piloto não existe'
   cmp -s "$DROP" <(expected_drop) || fail 'drop-in foi alterado; revisar manualmente'
   [[ "$(hash "$OLD")" == "$OLD_HASH" ]] || fail 'binário anterior divergiu'
   rm -- "$DROP"
   systemctl daemon-reload
   systemctl restart "$SERVICE"
   sleep 10
   systemctl is-active --quiet "$SERVICE"
   [[ "$(active_path)" == "$OLD" ]] || fail 'runtime original não confirmado'
   echo 'ROLLBACK OK: runtime original restaurado. Demais serviços preservados.'
   ;;
 *) fail 'usar --stage, --activate SHA_WEB_CONFIRMADO ou --rollback' ;;
esac
