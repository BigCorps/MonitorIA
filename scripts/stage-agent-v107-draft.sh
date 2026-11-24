#!/usr/bin/env bash
set -euo pipefail
channel="$1"
directory="$2"
case "$channel" in windows|windows-247|linux-x64|linux-arm64|android-pdv|android-conventional) ;; *) exit 2 ;; esac
[[ "${GITHUB_REPOSITORY:-}" == BigCorps/MonitorIA ]]
[[ "${GITHUB_REF:-}" == refs/heads/codex/agent-multiplatform-consolidation ]]
[[ "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ && "$(git rev-parse HEAD)" == "$GITHUB_SHA" ]]
[[ "$(gh api repos/BigCorps/MonitorIA --jq .private)" == true ]]
[[ "${TRUSTED_RELEASE_FINGERPRINT:-}" =~ ^[a-f0-9]{64}$ ]]
[[ -n "${MANIFEST_SIGNING_KEY_B64:-}" ]]
tag="rc-v107-${GITHUB_SHA:0:12}-$channel"
existing="$(gh api -X GET "repos/$GITHUB_REPOSITORY/releases" -f per_page=100 --paginate --jq ".[] | select(.tag_name == \"$tag\") | .id")"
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
  printf '{"channel":"%s","sourceCommit":"%s","distribution":"private draft","physicalValidation":"pending"}\n' "$channel" "$GITHUB_SHA" > RELEASE-MANIFEST.json
  assets+=(RELEASE-MANIFEST.json)
  sha256sum "${assets[@]}" > SHA256SUMS.txt
  openssl pkey -in "$key" -pubout -out RELEASE-PUBLIC-KEY.pem
  openssl pkeyutl -sign -rawin -inkey "$key" -in SHA256SUMS.txt -out SHA256SUMS.sig
  test "$(wc -c < SHA256SUMS.sig | tr -d '[:space:]')" -eq 64
  openssl pkeyutl -verify -rawin -pubin -inkey RELEASE-PUBLIC-KEY.pem -in SHA256SUMS.txt -sigfile SHA256SUMS.sig
  assets+=(SHA256SUMS.txt SHA256SUMS.sig RELEASE-PUBLIC-KEY.pem)
  gh release create "$tag" "${assets[@]}" --repo "$GITHUB_REPOSITORY" --target "$GITHUB_SHA" --draft --prerelease --title "MonitorIA 1.0.7 RC — $channel" --notes "Candidata privada para homologação. Fonte $GITHUB_SHA."
  gh api -X GET "repos/$GITHUB_REPOSITORY/releases" -f per_page=100 --paginate --jq ".[] | select(.tag_name == \"$tag\")" > release-record.json
  jq -e --arg sha "$GITHUB_SHA" --argjson size "${#assets[@]}" '.draft and .target_commitish==$sha and (.assets|length)==$size' release-record.json
  for asset in "${assets[@]}"; do
    digest="$(sha256sum "$asset" | cut -d' ' -f1)"
    jq -e --arg file "$asset" --arg digest "sha256:$digest" 'any(.assets[];.name==$file and .digest==$digest and .state=="uploaded")' release-record.json
  done
  jq -r '.html_url' release-record.json
)
