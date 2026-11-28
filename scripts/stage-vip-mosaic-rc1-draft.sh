#!/usr/bin/env bash
set -Eeuo pipefail
phase=authorization
trap 'status=$?; printf "VIP_RC1 phase=%s exit=%s\n" "$phase" "$status" >&2' ERR

[[ "${GITHUB_REPOSITORY:-}" == BigCorps/MonitorIA && "${MONITORIA_PRIVATE_RUN:-}" == true ]]
[[ "${GITHUB_ACTOR:-}" == BigCorps && "${GITHUB_TRIGGERING_ACTOR:-}" == BigCorps ]]
[[ "${GITHUB_REF:-}" == refs/heads/feature/vip-agent-mosaic-1.0.0 && "${GITHUB_EVENT_NAME:-}" == workflow_dispatch ]]
[[ "${GITHUB_SHA:-}" =~ ^[a-f0-9]{40}$ && "$(git rev-parse HEAD)" == "$GITHUB_SHA" ]]
source_commit="${VIP_TRANSFER_SOURCE:-$GITHUB_SHA}"
[[ "$source_commit" =~ ^[a-f0-9]{40}$ ]]
mode="${1:-}"
if [[ "$mode" != verify-key ]]; then [[ "${GH_TOKEN:-}" =~ ^[A-Za-z0-9_]+$ ]]; fi
phase=draft_preflight
downloads=BigCorps/MonitorIA-Downloads
api="repos/$downloads/releases"
tag="vip-mosaic-windows-v1.0.0-rc.1-${source_commit:0:12}"
if [[ "$mode" != verify-key ]]; then
  target="$(gh api "repos/$downloads/commits/main" --jq .sha)"
  [[ "$target" =~ ^[a-f0-9]{40}$ ]]
  existing="$(gh api --paginate "$api" --jq ".[] | select(.tag_name == \"$tag\") | .id")"
  if [[ "$mode" == resume ]]; then
    [[ "${3:-}" =~ ^[0-9]+$ && "$existing" == "$3" ]]
    release_id="$3"
    target="$(gh api "$api/$release_id" --jq .target_commitish)"
    [[ "$target" =~ ^[a-f0-9]{40}$ ]]
  else
    refs="$(gh api "repos/$downloads/git/matching-refs/tags/$tag" --jq ".[] | select(.ref == \"refs/tags/$tag\") | .ref")"
    [[ -z "$existing" && -z "$refs" ]] || { echo 'VIP RC.1 draft or tag already exists.' >&2; exit 1; }
  fi
  if [[ "$mode" == check ]]; then exit; fi
  [[ ( "$mode" == stage || "$mode" == resume ) && "${2:-}" ]] || exit 2
  cd -- "$2"
  setup=MonitorIA-VIP-Setup.exe
  manifest=RELEASE-MANIFEST.json
  actual="$(sha256sum "$setup" | cut -d ' ' -f1)"
  jq -e --arg source "$source_commit" --arg hash "$actual" --arg setup "$setup" '
    .version == "1.0.0-rc.1" and .sourceCommit == $source and .file == $setup and .sha256 == $hash
    and (.dependenciesManifestSha256 | test("^[a-f0-9]{64}$"))
    and (.authenticode.signerSha256 | test("^[a-f0-9]{64}$")) and .authenticode.timestampVerified == true
  ' "$manifest" >/dev/null

fi

phase=manifest_signing
umask 077
private_key="$(mktemp)"
trap 'rm -f -- "$private_key"' EXIT
printf '%s' "$MANIFEST_SIGNING_KEY_B64" | base64 -d > "$private_key"
public_key="$(mktemp)"
trap 'rm -f -- "$private_key" "$public_key"' EXIT
openssl pkey -in "$private_key" -passin pass: -pubout -out "$public_key" 2>/dev/null
openssl pkey -pubin -in "$public_key" -text_pub -noout | grep -qx 'ED25519 Public-Key:'
fingerprint="$(openssl pkey -pubin -in "$public_key" -outform DER | sha256sum | cut -d ' ' -f1)"
[[ "$fingerprint" == "$TRUSTED_RELEASE_FINGERPRINT" ]]
if [[ "$mode" == verify-key ]]; then exit; fi
cp "$public_key" RELEASE-PUBLIC-KEY.pem
sha256sum "$setup" "$manifest" > SHA256SUMS.txt
openssl pkeyutl -sign -rawin -inkey "$private_key" -passin pass: -in SHA256SUMS.txt -out SHA256SUMS.sig
openssl pkeyutl -verify -rawin -pubin -inkey RELEASE-PUBLIC-KEY.pem -in SHA256SUMS.txt -sigfile SHA256SUMS.sig >/dev/null
sha256sum --check SHA256SUMS.txt >/dev/null

anonymous_denied() {
  local status
  status="$(curl -q --silent --show-error --max-time 20 --output /dev/null --write-out '%{http_code}' \
    --header "Accept: $2" "$1")"
  [[ "$status" == 404 ]] || { echo "VIP draft anonymous access returned HTTP $status." >&2; exit 1; }
}

phase=draft_create
if [[ "$mode" == stage ]]; then
  record="$(gh api --method POST "$api" -f tag_name="$tag" -f target_commitish="$target" \
  -F draft=true -F prerelease=true -f name='MonitorIA VIP Mosaico 1.0.0-rc.1' \
  -f body='Instalador assinado para homologação restrita. A publicação exige aprovação.')"
  release_id="$(jq -er '.id | numbers' <<< "$record")"
  printf 'VIP RC.1 restricted draft ID: %s\n' "$release_id"
fi
verify_draft() {
  jq -e --arg tag "$tag" --arg target "$target" --argjson id "$release_id" '
    .id == $id and .tag_name == $tag and .target_commitish == $target
    and .draft == true and .prerelease == true and .published_at == null
  ' >/dev/null
}
record="$(gh api "$api/$release_id")"
verify_draft <<< "$record"
if [[ "$mode" == stage ]]; then jq -e '.assets | length == 0' <<< "$record" >/dev/null; fi
phase=draft_privacy
anonymous_denied "https://api.github.com/$api/$release_id" application/vnd.github+json
assets=("$setup" "$manifest" SHA256SUMS.txt SHA256SUMS.sig RELEASE-PUBLIC-KEY.pem)
allowed="$(printf '%s\n' "${assets[@]}" | jq -R . | jq -cs .)"
jq -e --argjson allowed "$allowed" 'all(.assets[]; .name as $name | $allowed | index($name) != null)' <<< "$record" >/dev/null
phase=draft_upload
for file in "${assets[@]}"; do
  # Credentials stay in stdin, the upload host and paths are fixed, and redirects are disabled.
  record="$(gh api "$api/$release_id")"
  verify_draft <<< "$record"
  prior="$(jq -cer --arg file "$file" '[.assets[] | select(.name == $file)]' <<< "$record")"
  if [[ "$prior" == '[]' ]]; then
    result="$(printf 'header = "Authorization: Bearer %s"\n' "$GH_TOKEN" |
    curl -q --config - --silent --show-error --fail --max-time 180 \
      --header 'Accept: application/vnd.github+json' --header 'Content-Type: application/octet-stream' \
      --data-binary "@$file" "https://uploads.github.com/$api/$release_id/assets?name=$file")"
    id="$(jq -er '.id | numbers' <<< "$result")"
  else
    digest="sha256:$(sha256sum "$file" | cut -d ' ' -f1)"
    id="$(jq -er --arg digest "$digest" 'select(length == 1) | .[0] |
      select(.digest == $digest and .state == "uploaded") | .id | numbers' <<< "$prior")"
  fi
  for type in application/vnd.github+json application/octet-stream; do
    anonymous_denied "https://api.github.com/$api/assets/$id" "$type"
  done
done
record="$(gh api "$api/$release_id")"
verify_draft <<< "$record"
jq -e --argjson count "${#assets[@]}" '.assets | length == $count' <<< "$record" >/dev/null
for file in "${assets[@]}"; do
  digest="sha256:$(sha256sum "$file" | cut -d ' ' -f1)"
  jq -e --arg file "$file" --arg digest "$digest" '
    any(.assets[]; .name == $file and .digest == $digest and .state == "uploaded")
  ' <<< "$record" >/dev/null
done
phase=draft_complete
printf 'VIP RC.1 restricted draft: https://github.com/%s/releases/tag/%s\n' "$downloads" "$tag"
