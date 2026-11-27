#!/usr/bin/env bash
set -euo pipefail

[[ "${GITHUB_REPOSITORY:-}" == BigCorps/MonitorIA && "${MONITORIA_PRIVATE_RUN:-}" == true ]]
[[ "${GITHUB_ACTOR:-}" == BigCorps && "${GITHUB_TRIGGERING_ACTOR:-}" == BigCorps ]]
[[ "${GITHUB_REF:-}" == refs/heads/feature/vip-agent-mosaic-1.0.0 && "${GITHUB_EVENT_NAME:-}" == workflow_dispatch ]]
[[ "${GITHUB_SHA:-}" =~ ^[a-f0-9]{40}$ && "$(git -C signing-tools rev-parse HEAD)" == "$GITHUB_SHA" ]]
[[ "${MONITORIA_SOURCE_SHA:-}" =~ ^[a-f0-9]{40}$ ]]

tag="vip-mosaic-windows-homologacao-assinada-v1.0.0-beta.1-${MONITORIA_SOURCE_SHA:0:12}"
bundle="MonitorIA-VIP-Mosaico-1.0.0-beta.1-Homologacao-assinada.zip"
downloads="BigCorps/MonitorIA-Downloads"
release_endpoint="repos/$downloads/releases"
draft_target=""
asset_api="https://api.github.com/$release_endpoint/assets"
release_id=""
declare -a uploaded=()

read_draft() {
  gh api --method GET "$release_endpoint" -f per_page=100 --paginate \
    --jq ".[] | select(.tag_name == \"$tag\")$1"
}

check_tag() {
  local matches refs
  matches="$(read_draft ' | .id')"
  refs="$(gh api "repos/$downloads/git/matching-refs/tags/$tag" \
    --jq ".[] | select(.ref == \"refs/tags/$tag\") | .ref")"
  [[ -z "$matches" && -z "$refs" ]] || { echo 'The homologation draft or tag already exists.' >&2; exit 1; }
}


is_expected_draft() {
  jq -e --arg id "$release_id" --arg tag "$tag" --arg target "$draft_target" \
    '(.id | tostring) == $id and .tag_name == $tag and
     .draft == true and .prerelease == true and .published_at == null and .target_commitish == $target' >/dev/null
}

check_anonymous_denial() {
  local status
  # Never pass credentials or read a user config in this anonymous request.
  status="$(curl -q --silent --show-error --max-time 20 --output /dev/null --write-out '%{http_code}' \
    --header 'Accept: application/octet-stream' "$1")"
  [[ "$status" == 404 ]] || { echo 'Anonymous GitHub access was not rejected as expected.' >&2; exit 1; }
}

cleanup_uploaded_assets() {
  local asset current name id
  for asset in "${uploaded[@]}"; do
    name="${asset%:*}"
    id="${asset##*:}"
    # Check the draft ID and membership again before each deletion. Preserve
    # the draft itself and ignore assets for which this run has no upload ID.
    if current="$(gh api "$release_endpoint/$release_id")" && is_expected_draft <<< "$current" &&
         jq -e --arg name "$name" --arg id "$id" \
           'any(.assets[]; .name == $name and (.id | tostring) == $id)' <<< "$current" >/dev/null; then
      gh api --method DELETE "$release_endpoint/assets/$id" --silent ||
        echo 'A staged asset could not be removed after verification failed.' >&2
    else
      echo 'Draft identity or staged asset could not be confirmed during cleanup.' >&2
    fi
  done
}

mode="${1:-}"
case "$mode" in
  check)
    for tool in git gh jq openssl sha256sum base64 curl; do command -v "$tool" >/dev/null; done
    [[ "${GH_TOKEN:-}" =~ ^[A-Za-z0-9_]+$ ]] || { echo 'Missing private configuration: MONITORIA_DOWNLOADS_PUBLISH_TOKEN' >&2; exit 1; }
    [[ "$(gh api "repos/$downloads" --jq .private)" == false ]]
    target="$(gh api "repos/$downloads/commits/main" --jq .sha)"
    [[ "$target" =~ ^[a-f0-9]{40}$ ]]
    check_tag
    exit
    ;;
  verify-key|stage) ;;
  *) exit 2 ;;
esac

[[ "${TRUSTED_RELEASE_FINGERPRINT:-}" =~ ^[a-f0-9]{64}$ ]]
umask 077
key_dir="$(mktemp -d)"
cleanup() {
  local exit_status=$?
  trap - EXIT
  if (( exit_status != 0 )) && [[ -n "$release_id" ]]; then
    cleanup_uploaded_assets
  fi
  rm -- "$key_dir"/{key.pem,RELEASE-PUBLIC-KEY.pem,probe,probe.sig} 2>/dev/null || true
  rmdir -- "$key_dir"
  exit "$exit_status"
}
trap cleanup EXIT
key="$key_dir/key.pem"
public_key="$key_dir/RELEASE-PUBLIC-KEY.pem"
printf '%s' "$MANIFEST_SIGNING_KEY_B64" | base64 --decode > "$key"
openssl pkey -in "$key" -passin pass: -pubout -out "$public_key" 2>/dev/null
openssl pkey -pubin -in "$public_key" -text_pub -noout | grep -qx 'ED25519 Public-Key:'
fingerprint="$(openssl pkey -pubin -in "$public_key" -outform DER | sha256sum | cut -d' ' -f1)"
[[ "$fingerprint" == "$TRUSTED_RELEASE_FINGERPRINT" ]] || { echo 'Manifest signing key fingerprint mismatch.' >&2; exit 1; }

if [[ "$mode" == verify-key ]]; then
  printf 'MonitorIA VIP Mosaico manifest key check\n' > "$key_dir/probe"
  openssl pkeyutl -sign -rawin -inkey "$key" -passin pass: -in "$key_dir/probe" -out "$key_dir/probe.sig" 2>/dev/null
  [[ "$(wc -c < "$key_dir/probe.sig" | tr -d '[:space:]')" == 64 ]]
  exit
fi

check_tag
[[ "$(git -C private-src rev-parse HEAD)" == "$MONITORIA_SOURCE_SHA" ]]
[[ "$(gh api "repos/$downloads" --jq .private)" == false ]]
draft_target="$(gh api "repos/$downloads/commits/main" --jq .sha)"
[[ "$draft_target" =~ ^[a-f0-9]{40}$ ]]
cd release-vip-signed
[[ -f "$bundle" && ! -L "$bundle" && -s "$bundle" ]]
bundle_digest="$(sha256sum "$bundle" | cut -d' ' -f1)"
jq -e \
  '(.files | keys == ["LEIA-ME.txt", "MonitorIA-VIP-CapturePreview.exe", "MonitorIA-VIP-Simulador.html"]) and
   (.files | all(.[]; test("^[a-f0-9]{64}$"))) and
   (.authenticode.file == "MonitorIA-VIP-CapturePreview.exe") and
   (.authenticode.signerSha256 | test("^[a-f0-9]{64}$")) and (.authenticode.timestampVerified == true)' \
  WINDOWS-VERIFICATION.json >/dev/null
jq --arg source "$MONITORIA_SOURCE_SHA" --arg workflow "$GITHUB_SHA" --arg bundle "$bundle" \
  --arg digest "$bundle_digest" --arg target "$draft_target" --arg key "$fingerprint" '{
  version: "1.0.0-beta.1", artifactType: "homologation-preview", channel: "vip-mosaic-windows",
  sourceRepository: "BigCorps/MonitorIA", sourceBranch: "feature/vip-agent-mosaic-1.0.0",
  sourceCommit: $source, workflowCommit: $workflow, draftTargetCommit: $target, archive: $bundle, sha256: $digest,
  manifestSigningKeySha256: $key, distribution: "draft", windowsInteractiveValidation: "operator-confirmed",
  files: .files, authenticode: {
    file: .authenticode.file, signerSha256: .authenticode.signerSha256,
    timestampVerified: .authenticode.timestampVerified
  }
}' WINDOWS-VERIFICATION.json > RELEASE-MANIFEST.json
sha256sum "$bundle" RELEASE-MANIFEST.json > SHA256SUMS.txt
cp "$public_key" RELEASE-PUBLIC-KEY.pem
openssl pkeyutl -sign -rawin -inkey "$key" -passin pass: -in SHA256SUMS.txt -out SHA256SUMS.sig 2>/dev/null
openssl pkeyutl -verify -rawin -pubin -inkey RELEASE-PUBLIC-KEY.pem -in SHA256SUMS.txt -sigfile SHA256SUMS.sig >/dev/null
sha256sum --check SHA256SUMS.txt >/dev/null

assets=("$bundle" RELEASE-MANIFEST.json SHA256SUMS.txt SHA256SUMS.sig RELEASE-PUBLIC-KEY.pem)
[[ "${GH_TOKEN:-}" =~ ^[A-Za-z0-9_]+$ ]]
record="$(gh api --method POST "$release_endpoint" -f tag_name="$tag" -f target_commitish="$draft_target" \
  -F draft=true -F prerelease=true -f name='MonitorIA VIP Mosaico 1.0.0-beta.1 — homologação Windows' \
  -f body='Prévia de captura gráfica assinada e simulador. Acesso restrito a colaboradores com escrita. Prévia assinada para homologação interna.')"
release_id="$(jq -er '.id | numbers' <<< "$record")"
[[ "$release_id" =~ ^[0-9]+$ ]]
is_expected_draft <<< "$record"
jq -e '.assets | length == 0' <<< "$record" >/dev/null
record="$(gh api "$release_endpoint/$release_id")"
is_expected_draft <<< "$record"
jq -e '.assets | length == 0' <<< "$record" >/dev/null
check_anonymous_denial "https://api.github.com/$release_endpoint/$release_id"

for file in "${assets[@]}"; do
  # The write token goes directly to curl's stdin. The endpoint is fixed to the
  # public Downloads repository and the verified draft ID. Forbid redirects.
  response="$(printf 'header = "Authorization: Bearer %s"\n' "$GH_TOKEN" |
    curl -q --config - --silent --show-error --fail --max-time 180 \
      --header 'Accept: application/vnd.github+json' --header 'Content-Type: application/octet-stream' \
      --data-binary "@$file" "https://uploads.github.com/$release_endpoint/$release_id/assets?name=$file")"
  id="$(jq -er '.id | numbers' <<< "$response")"
  [[ "$id" =~ ^[0-9]+$ ]]
  uploaded+=("$file:$id")
done

record="$(gh api "$release_endpoint/$release_id")"
is_expected_draft <<< "$record"
jq -e --argjson count "${#assets[@]}" '.assets | length == $count' <<< "$record" >/dev/null
for asset in "${uploaded[@]}"; do
  file="${asset%:*}"
  id="${asset##*:}"
  digest="sha256:$(sha256sum "$file" | cut -d' ' -f1)"
  jq -e --arg id "$id" --arg file "$file" --arg digest "$digest" \
    'any(.assets[]; (.id | tostring) == $id and .name == $file and .digest == $digest and .state == "uploaded")' \
    <<< "$record" >/dev/null
  check_anonymous_denial "$asset_api/$id"
done
echo 'Unpublished draft, uploaded asset digests, and anonymous access denial verified.'
