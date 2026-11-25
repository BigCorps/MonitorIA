#!/usr/bin/env bash
set -euo pipefail
channel="$1"
directory="$2"
case "$channel" in windows|windows-247|linux-x64|linux-arm64|android-pdv|android-conventional) ;; *) exit 2 ;; esac
[[ "${GITHUB_REPOSITORY:-}" == BigCorps/MonitorIA ]]
release_version=1.0.7
case "${GITHUB_REF:-}" in
  refs/heads/codex/agent-multiplatform-consolidation) ;;
  refs/heads/codex/agent-v108-rtmp-local)
    [[ "$channel" == windows-247 && "${MONITORIA_STAGE_DOWNLOADS_DRAFT:-}" == v108 ]]
    release_version=1.0.8
    ;;
  *) exit 2 ;;
esac
[[ "${GITHUB_EVENT_NAME:-}" == workflow_dispatch ]]
[[ "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ && "$(git rev-parse HEAD)" == "$GITHUB_SHA" ]]

# Preserve the original private draft path for multi-platform builds.
# The temporary-public bridge accepts ONLY an owner-dispatched Windows 24/7
# candidate and writes ONLY an unpublished draft to the public Downloads repo.
stage_repository="$GITHUB_REPOSITORY"
stage_target="$GITHUB_SHA"
if [[ "${MONITORIA_STAGE_DOWNLOADS_DRAFT:-}" == v108 ]]; then
  # The Downloads token can read/write ONLY the public distribution repository.
  # Require the exact Windows channel and the owner's manual dispatch; do not
  # expose a public release or change the official 1.0.7 artifacts.
  [[ "$release_version" == 1.0.8 && "$channel" == windows-247 ]]
  [[ "${GITHUB_ACTOR:-}" == BigCorps ]]
  [[ "$(gh api repos/BigCorps/MonitorIA-Downloads --jq .private)" == false ]]
  stage_repository="BigCorps/MonitorIA-Downloads"
  stage_target="$(gh api repos/BigCorps/MonitorIA-Downloads/commits/main --jq .sha)"
  [[ "$stage_target" =~ ^[a-f0-9]{40}$ ]]
elif [[ "${MONITORIA_STAGE_DOWNLOADS_DRAFT:-}" == true ]]; then
  [[ "$channel" == windows-247 && "${GITHUB_ACTOR:-}" == BigCorps ]]
  [[ "$(gh api repos/BigCorps/MonitorIA --jq .private)" == false ]]
  [[ "$(gh api repos/BigCorps/MonitorIA-Downloads --jq .private)" == false ]]
  stage_repository="BigCorps/MonitorIA-Downloads"
  stage_target="$(gh api repos/BigCorps/MonitorIA-Downloads/commits/main --jq .sha)"
  [[ "$stage_target" =~ ^[0-9a-f]{40}$ ]]
else
  [[ "$(gh api repos/BigCorps/MonitorIA --jq .private)" == true ]]
fi

[[ "${TRUSTED_RELEASE_FINGERPRINT:-}" =~ ^[a-f0-9]{64}$ ]]
[[ -n "${MANIFEST_SIGNING_KEY_B64:-}" ]]
release_digits="${release_version//./}"
tag="rc-v$release_digits-${GITHUB_SHA:0:12}-$channel"
existing="$(gh api -X GET "repos/$stage_repository/releases" -f per_page=100 --paginate --jq ".[] | select(.tag_name == \"$tag\") | .id")"
[[ -z "$existing" ]] || { echo 'Immutable candidate already exists'; exit 1; }
umask 077
key="$(mktemp)"
trap 'unlink "$key"' EXIT
printf '%s' "$MANIFEST_SIGNING_KEY_B64" | base64 --decode > "$key"
fingerprint="$(openssl pkey -in "$key" -pubout -outform DER | sha256sum | cut -d' ' -f1)"
[[ "$fingerprint" == "$TRUSTED_RELEASE_FINGERPRINT" ]]
(
  cd "$directory"
  case "$channel" in
    windows-247) assets=(MonitorIA-Setup.exe) ;;
    windows) assets=(MonitorIA-Setup.exe MonitorIA-Store-Setup.exe) ;;
    linux-*) assets=("monitoria-agent-$channel-1.0.7.tar.gz") ;;
    android-pdv) assets=(MonitorIA-Android-PDV-0.2.21-private.apk) ;;
    android-conventional) assets=(MonitorIA-Android-0.3.0.apk) ;;
  esac
  for asset in "${assets[@]}"; do test -s "$asset"; done
  if [[ "$channel" == android-* ]]; then test -s VERIFIED-RELEASE.json; assets+=(VERIFIED-RELEASE.json); fi
  printf '{"version":"%s","channel":"%s","sourceRepository":"BigCorps/MonitorIA","sourceCommit":"%s","draftRepository":"%s","draftTargetCommit":"%s","distribution":"draft","physicalValidation":"pending"}\n' \
    "$release_version" "$channel" "$GITHUB_SHA" "$stage_repository" "$stage_target" > RELEASE-MANIFEST.json
  assets+=(RELEASE-MANIFEST.json)
  sha256sum "${assets[@]}" > SHA256SUMS.txt
  openssl pkey -in "$key" -pubout -out RELEASE-PUBLIC-KEY.pem
  openssl pkeyutl -sign -rawin -inkey "$key" -in SHA256SUMS.txt -out SHA256SUMS.sig
  test "$(wc -c < SHA256SUMS.sig | tr -d '[:space:]')" -eq 64
  openssl pkeyutl -verify -rawin -pubin -inkey RELEASE-PUBLIC-KEY.pem -in SHA256SUMS.txt -sigfile SHA256SUMS.sig
  assets+=(SHA256SUMS.txt SHA256SUMS.sig RELEASE-PUBLIC-KEY.pem)
  gh release create "$tag" "${assets[@]}" --repo "$stage_repository" --target "$stage_target" --draft --prerelease --title "MonitorIA $release_version RC — $channel" --notes "Candidata NÃO PUBLICADA para homologação. Fonte privada/histórica: BigCorps/MonitorIA commit $GITHUB_SHA. Nenhuma aprovação de publicação automática."
  gh api -X GET "repos/$stage_repository/releases" -f per_page=100 --paginate --jq ".[] | select(.tag_name == \"$tag\")" > release-record.json
  jq -e --arg sha "$stage_target" --argjson size "${#assets[@]}" '.draft and .published_at == null and .target_commitish==$sha and (.assets|length)==$size' release-record.json
  for asset in "${assets[@]}"; do
    digest="$(sha256sum "$asset" | cut -d' ' -f1)"
    jq -e --arg file "$asset" --arg digest "sha256:$digest" 'any(.assets[];.name==$file and .digest==$digest and .state=="uploaded")' release-record.json
  done
  jq -r '.html_url' release-record.json
)
