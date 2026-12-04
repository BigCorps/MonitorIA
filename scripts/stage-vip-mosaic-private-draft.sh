#!/usr/bin/env bash
set -Eeuo pipefail

repo=BigCorps/MonitorIA
api="https://api.github.com/repos/$repo"
installer=MonitorIA-VIP-Setup.exe
manifest=RELEASE-MANIFEST.json
checksums=SHA256SUMS.txt
phase=authorization
trap 'printf "::error::VIP Windows distribution failed. phase=%s\n" "$phase" >&2' ERR
fail() { printf '::error::VIP Windows distribution failed. phase=%s. %s\n' "$phase" "$1" >&2; exit 1; }

assert_anonymous_denied() {
  local url=$1 accept=$2 status
  status=$(curl --disable --silent --show-error --connect-timeout 10 --max-time 30 \
    --output /dev/null --write-out '%{http_code}' --header "Accept: $accept" "$url")
  [[ $status == 404 ]] || fail "Anonymous access was not denied (HTTP $status)."
}

[[ ${GITHUB_REPOSITORY:-} == "$repo" && ${GITHUB_EVENT_NAME:-} == workflow_dispatch &&
   ${GITHUB_REF:-} == refs/heads/main && ${GITHUB_ACTOR:-} == BigCorps &&
   ${GITHUB_TRIGGERING_ACTOR:-} == BigCorps && ${GITHUB_ACTIONS:-} == true &&
   ${GITHUB_SHA:-} =~ ^[0-9a-f]{40}$ && ${GITHUB_RUN_ID:-} =~ ^[1-9][0-9]*$ &&
   ${GITHUB_RUN_ATTEMPT:-} =~ ^[1-9][0-9]*$ ]] ||
  fail 'The protected workflow in the private repository is required.'
[[ ${GH_TOKEN:-} =~ ^[a-zA-Z0-9._~+/-]+=*$ ]] || fail 'The GitHub Actions bearer token is unavailable or malformed.'
[[ $(git rev-parse HEAD) == "$GITHUB_SHA" ]] || fail 'Unexpected source revision.'
metadata=$(gh api "repos/$repo")
jq -e --arg repo "$repo" '.private and .full_name == $repo and .default_branch == "main"' <<< "$metadata" >/dev/null
assert_anonymous_denied "$api" application/vnd.github+json

version=$(sed -n 's/^AppVersion=//p' installer/monitoria-vip-mosaic.iss | tr -d '\r')
[[ $version =~ ^[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$ ]] || fail 'Invalid source installer version.'
tag="vip-mosaic-windows-internal-$version-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
marker="<!-- vip-mosaic-internal source=$GITHUB_SHA run=$GITHUB_RUN_ID attempt=$GITHUB_RUN_ATTEMPT -->"
verify_draft() {
  jq -e --arg sha "$GITHUB_SHA" --arg marker "$marker" --arg tag "$tag" --arg id "$id" '
    .draft == true and .prerelease == true and .published_at == null and .target_commitish == $sha and
    .tag_name == $tag and (.body | contains($marker)) and (.id | tostring) == $id and
    all(.assets[]; .name == "MonitorIA-VIP-Setup.exe" or .name == "RELEASE-MANIFEST.json" or .name == "SHA256SUMS.txt")
  ' >/dev/null || fail 'Draft identity, source or state differs.'
}
asset_for() {
  jq -ce --arg name "$1" '[.assets[] | select(.name == $name)] |
    if length <= 1 then first // {} else error("duplicate asset") end'
}
verify_asset() {
  local id name=$1 hash=$2
  id=$(jq -er --arg hash "sha256:$hash" 'select(.state == "uploaded" and .digest == $hash) | .id | select(type == "number")') ||
    fail "GitHub asset digest differs for $name."
  assert_anonymous_denied "$api/releases/assets/$id" application/vnd.github+json
  assert_anonymous_denied "$api/releases/assets/$id" application/octet-stream
}

case ${1:-} in
  preflight)
    phase=draft_reserve
    notes=$(printf '%s\n\nHomologação interna. O instalador está sem assinatura digital.\n\nFonte `%s`. Run `%s`.' "$marker" "$GITHUB_SHA" "$GITHUB_RUN_ID")
    draft=$(gh api --method POST "repos/$repo/releases" -f tag_name="$tag" -f target_commitish="$GITHUB_SHA" \
      -F draft=true -F prerelease=true -f name="MonitorIA VIP Mosaico $version · homologação Windows" -f body="$notes")
    id=$(jq -er '.id | numbers' <<< "$draft")
    verify_draft <<< "$draft"
    phase=draft_preflight
    draft=$(gh api "repos/$repo/releases/$id")
    verify_draft <<< "$draft"
    assert_anonymous_denied "$api/releases/$id" application/vnd.github+json
    printf 'VIP_PRIVATE_DRAFT_ID=%s\n' "$id" >> "$GITHUB_ENV"
    exit 0
    ;;
  stage) [[ $# == 2 ]] || fail 'Pass the qualified release directory.' ;;
  *) fail 'Unknown mode.' ;;
esac

phase=local_integrity
cd -- "$2"
for name in "$installer" "$manifest" "$checksums"; do
  [[ -f $name && ! -L $name && -s $name ]] || fail 'A required release file is missing.'
done
jq -e --arg sha "$GITHUB_SHA" --arg run "$GITHUB_RUN_ID" --arg attempt "$GITHUB_RUN_ATTEMPT" --arg file "$installer" --arg version "$version" '
  .sourceCommit == $sha and .runId == $run and .runAttempt == $attempt and .file == $file and .authenticode == "NotSigned" and
  .version == $version and (.sha256 | test("^[0-9a-f]{64}$")) and (.dependenciesManifestSha256 | test("^[0-9a-f]{64}$"))
' "$manifest" >/dev/null
installer_hash=$(jq -r '.sha256' "$manifest")
[[ $(tr -d '\r' < "$checksums") == "$installer_hash  $installer" ]] || fail 'SHA-256 manifest differs.'
printf '%s  %s\n' "$installer_hash" "$installer" | sha256sum --check --strict

phase=draft_identity
id=${VIP_PRIVATE_DRAFT_ID:-}
[[ $id =~ ^[1-9][0-9]*$ ]] || fail 'The private Draft was not reserved.'
draft=$(gh api "repos/$repo/releases/$id")
verify_draft <<< "$draft"
assert_anonymous_denied "$api/releases/$id" application/vnd.github+json

phase=upload_and_digests
for name in "$manifest" "$checksums" "$installer"; do
  hash=$(sha256sum "$name" | cut -d ' ' -f1)
  for attempt in 1 2 3; do
    draft=$(gh api "repos/$repo/releases/$id")
    verify_draft <<< "$draft"
    asset=$(asset_for "$name" <<< "$draft")
    if [[ $asset != '{}' ]]; then
      if jq -e '.state == "starter" and .size == 0' <<< "$asset" >/dev/null; then
        # GitHub can leave an empty placeholder after a 502 from asset upload.
        # It is safe to retry only the empty entry in this exact Draft.
        (( attempt < 3 )) || fail "GitHub did not finish $name."
        starter_id=$(jq -er '.id | select(type == "number")' <<< "$asset")
        gh api --method DELETE "repos/$repo/releases/assets/$starter_id" >/dev/null
      else
        verify_asset "$name" "$hash" <<< "$asset"
        break
      fi
    fi
    (( attempt < 3 )) || fail "GitHub did not retain $name."
    printf 'header = "Authorization: Bearer %s"\n' "$GH_TOKEN" |
      curl --disable --config - --silent --show-error --fail --max-time 180 \
        --header 'Accept: application/vnd.github+json' --header 'Content-Type: application/octet-stream' \
        --data-binary "@$name" "https://uploads.github.com/repos/$repo/releases/$id/assets?name=$name" >/dev/null ||
      printf 'Upload acknowledgement unavailable. Checking for the existing asset before retrying.\n'
  done
done

phase=authenticated_download
draft=$(gh api "repos/$repo/releases/$id")
verify_draft <<< "$draft"
jq -e '.assets | length == 3' <<< "$draft" >/dev/null
asset_id=$(asset_for "$installer" <<< "$draft" | jq -er '.id')
copy=$(mktemp)
trap 'rm -f -- "$copy"' EXIT
gh api "repos/$repo/releases/assets/$asset_id" -H 'Accept: application/octet-stream' > "$copy"
printf '%s  %s\n' "$installer_hash" "$copy" | sha256sum --check --strict
url=$(jq -er --arg prefix "https://github.com/$repo/releases/" '.html_url | select(startswith($prefix))' <<< "$draft")
printf '### MonitorIA VIP Mosaico %s\n\n- [Baixar o instalador no Draft privado](%s)\n- Fonte `%s`\n- SHA-256 `%s`\n- Instalador sem assinatura digital, para homologação interna.\n' \
  "$version" "$url" "$GITHUB_SHA" "$installer_hash" >> "$GITHUB_STEP_SUMMARY"
