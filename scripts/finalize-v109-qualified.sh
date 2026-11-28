#!/usr/bin/env bash
set -euo pipefail
[[ "$GITHUB_REPOSITORY" == BigCorps/MonitorIA && "$GITHUB_REF" == refs/heads/codex/agent-v109-stability && "$GITHUB_EVENT_NAME" == workflow_dispatch ]]
[[ "$GITHUB_ACTOR" == BigCorps && "${GITHUB_TRIGGERING_ACTOR:-}" == BigCorps ]]
[[ "$(gh api repos/BigCorps/MonitorIA-Downloads --jq .private)" == false ]]
repo=BigCorps/MonitorIA-Downloads
source=339046a946a884d898fb9120c7e109b4c5798c35
qualification_workflow=1d3aa85367393642673e7ac23aaa2e54179dd9bb
qualification_run=46066298450
mode="$1"; channel="$2"; dir="$3"
qual_channel="$channel"
case "$channel" in
 windows|windows-247|windows-store)
   qual_channel=windows
   release=461053793; qualification_id=802016332; qualification_hash=2d0eba9563784d211df0b88ece5af357c658e6d11cf00a711b488150f80e7376
   asset=802016333; filename=windows-components-1.0.9.tar.gz; hash=096e1f3d97f9c8b4f96f908b3d7b6bb7a235568492eec98d450575a26b8ea5b0
   gate=compiled_components_only; final=(MonitorIA-Setup.exe)
   if [[ "$channel" == windows ]]; then final+=(MonitorIA-Store-Setup.exe); elif [[ "$channel" == windows-store ]]; then final=(MonitorIA-Store-Setup.exe); fi ;;
 linux-x64)
   release=461053022; qualification_id=802013666; qualification_hash=783ffa554955e23c90b54c4e9415ab0cb197a329b6ed545fecef7bcb946f73af
   asset=802013664; filename=monitoria-agent-linux-x64-1.0.9.tar.gz; hash=cd174f2255a8563849eb066c2539d4d51e416ca706abd169ac36e9744bf7f71c
   gate=native_upgrade_verified; final=("$filename") ;;
 linux-arm64)
   release=461053024; qualification_id=802013707; qualification_hash=4ec4cfe9ddd9ab8967881583ba25c311deca4b128d3c4339a9450a871d0953c0
   asset=802013712; filename=monitoria-agent-linux-arm64-1.0.9.tar.gz; hash=13a21b09b517d6916e5b530fff98216826b62ead2db0cc6a4c74e1116247f2ae
   gate=native_upgrade_verified; final=("$filename") ;;
 android-pdv)
   release=461056387; qualification_id=802026622; qualification_hash=3aea6e2a140f03b0494bf2fd56f9cacc07a5ecfbfefa34fe6fc9d9db0203b9f8
   asset=802026612; filename=MonitorIA-Android-PDV-0.2.22-private.apk; hash=d2f62d6ec5d1c162b13ca057ff63a7680002c444e0332be018a8c7e9e3e298e6
   gate=certificate_and_upgrade_verified; final=("$filename" VERIFIED-RELEASE.json) ;;
 android-conventional)
   release=461061104; qualification_id=802045197; qualification_hash=e383cd9784b8f710ae6030a06014ed21b942d724251e806c8c4b5832f548c6d7
   asset=802045195; filename=MonitorIA-Android-0.3.1-UNSIGNED-NOT-FOR-INSTALL.apk; hash=f1b762a486a8e1f4984adcc27eb3c1ff322e86f29e67e4f45c5529b1a2074549
   qualification_workflow=69c31a6ca3e497715ba29ffb7c39a036d8aa325c; qualification_run=46067170808
   qual_channel=android-conventional-unsigned; gate=compile-lint-jvm-only; final=(MonitorIA-Android-0.3.1.apk VERIFIED-RELEASE.json) ;;
 *) exit 2 ;;
esac
tag="rc-v109-339046a946a8-$channel"
check_final_tag() {
 local existing refs
 existing="$(gh api --method GET "repos/$repo/releases" -f per_page=100 --paginate --jq ".[] | select(.tag_name == \"$tag\") | .id")"
 refs="$(gh api "repos/$repo/git/matching-refs/tags/$tag" --jq '.[].ref')"
 [[ -z "$existing" ]] && ! grep -Fxq "refs/tags/$tag" <<< "$refs" || { echo 'Final draft or tag already exists; preserve it.' >&2; exit 1; }
}
fetch_asset() {
 local id="$1" name="$2" digest="$3"
 jq -e --argjson id "$id" --arg name "$name" --arg hash "sha256:$digest" 'any(.assets[]; .id==$id and .name==$name and .digest==$hash and .state=="uploaded")' <<< "$record" >/dev/null
 gh api "repos/$repo/releases/assets/$id" -H 'Accept: application/octet-stream' > "$name"
 printf '%s  %s\n' "$digest" "$name" | sha256sum -c
}
if [[ "$mode" == fetch ]]; then
 check_final_tag
 record="$(gh api "repos/$repo/releases/$release")"
 jq -e --arg tag "qual-v109-339046a946a8-$qual_channel" --arg target "$qualification_workflow" '.draft and .prerelease and .published_at==null and .tag_name==$tag and .target_commitish==$target' <<< "$record" >/dev/null
 mkdir -p "$dir"; cd "$dir"
 fetch_asset "$qualification_id" QUALIFICATION.json "$qualification_hash"
 if [[ "$channel" == android-conventional ]]; then
   jq -e --arg source "$source" --arg workflow "$qualification_workflow" --arg run "$qualification_run" '.sourceCommit==$source and .workflowCommit==$workflow and (.workflowRun|tostring)==$run and .qualification=="compile-lint-jvm-only" and .distribution=="not-for-install" and .signature=="missing" and .package=="cam.monitoria.agent" and .versionCode==2 and .versionName=="0.3.1"' QUALIFICATION.json >/dev/null
 else
  jq -e --arg channel "$qual_channel" --arg source "$source" --arg workflow "$qualification_workflow" --arg run "$qualification_run" --arg gate "$gate" '.channel==$channel and .sourceCommit==$source and .workflowCommit==$workflow and (.workflowRun|tostring)==$run and .qualification==$gate and .distribution=="qualification-only"' QUALIFICATION.json >/dev/null
 fi
 fetch_asset "$asset" "$filename" "$hash"
 if [[ "$channel" == android-pdv ]]; then
   fetch_asset 802026611 VERIFIED-RELEASE.json 181d84392d3db5865b1a4a6f50835c38b9e6e89379ac01940827e69cfd154135
   jq -e --arg source "$source" --arg hash "$hash" '.sourceCommit==$source and .sha256==$hash and .package=="cam.monitoria.agent.privatepilot" and .versionCode==24 and .versionName=="0.2.22-private"' VERIFIED-RELEASE.json >/dev/null
 fi
 exit 0
fi
[[ "$mode" == sign ]]
check_final_tag
[[ "$TRUSTED_RELEASE_FINGERPRINT" =~ ^[a-f0-9]{64}$ && -n "$MANIFEST_SIGNING_KEY_B64" ]] || { echo 'Missing original manifest key binding'; exit 1; }
umask 077
key="$(mktemp)"
trap 'rm -f "$key"' EXIT
printf '%s' "$MANIFEST_SIGNING_KEY_B64" | base64 -d > "$key"
[[ "$(openssl pkey -in "$key" -passin pass: -pubout -outform DER | sha256sum | cut -d' ' -f1)" == "$TRUSTED_RELEASE_FINGERPRINT" ]]
cd "$dir"
if [[ "$channel" != windows && "$channel" != windows-247 && "$channel" != windows-store ]]; then printf '%s  %s\n' "$hash" "$filename" | sha256sum -c; fi
printf '%s  %s\n' "$qualification_hash" QUALIFICATION.json | sha256sum -c
if [[ "$channel" == android-pdv ]]; then printf '%s  %s\n' 181d84392d3db5865b1a4a6f50835c38b9e6e89379ac01940827e69cfd154135 VERIFIED-RELEASE.json | sha256sum -c; fi
if [[ "$channel" == android-conventional ]]; then
  cert="$(printf '%s' "${EXPECTED_CERT_SHA256:-}" | tr -d ':' | tr '[:upper:]' '[:lower:]')"
  [[ "$cert" =~ ^[a-f0-9]{64}$ ]]
  signed_hash="$(sha256sum MonitorIA-Android-0.3.1.apk | cut -d' ' -f1)"
  jq -e --arg source "$source" --arg cert "$cert" --arg hash "$signed_hash" '.sourceCommit==$source and .package=="cam.monitoria.agent" and .versionCode==2 and .versionName=="0.3.1" and .certificateSha256==$cert and .sha256==$hash' VERIFIED-RELEASE.json >/dev/null
fi
for file in "${final[@]}"; do test -s "$file"; done
target="$(gh api "repos/$repo/commits/main" --jq .sha)"
[[ "$target" =~ ^[a-f0-9]{40}$ ]]
jq -n --arg channel "$channel" --arg source "$source" --arg workflow "$qualification_workflow" --arg signingWorkflow "$GITHUB_SHA" --arg target "$target" --arg hash "$hash" '{version:"1.0.9",channel:$channel,sourceRepository:"BigCorps/MonitorIA",sourceCommit:$source,qualificationWorkflowCommit:$workflow,signingWorkflowCommit:$signingWorkflow,draftTargetCommit:$target,qualifiedInputSha256:$hash,distribution:"draft",physicalValidation:"pending"}' > RELEASE-MANIFEST.json
final+=(QUALIFICATION.json RELEASE-MANIFEST.json)
sha256sum "${final[@]}" > SHA256SUMS.txt
openssl pkey -in "$key" -passin pass: -pubout -out RELEASE-PUBLIC-KEY.pem
openssl pkeyutl -sign -rawin -inkey "$key" -passin pass: -in SHA256SUMS.txt -out SHA256SUMS.sig
test "$(wc -c < SHA256SUMS.sig | tr -d '[:space:]')" -eq 64
openssl pkeyutl -verify -rawin -pubin -inkey RELEASE-PUBLIC-KEY.pem -in SHA256SUMS.txt -sigfile SHA256SUMS.sig
final+=(SHA256SUMS.txt SHA256SUMS.sig RELEASE-PUBLIC-KEY.pem)
gh release create "$tag" "${final[@]}" --repo "$repo" --target "$target" --draft --prerelease --title "MonitorIA 1.0.9 signed RC — $channel" --notes 'Draft assinado para homologação física; não publicar automaticamente.' >/dev/null
record="$(gh api --method GET "repos/$repo/releases" -f per_page=100 --paginate --jq ".[] | select(.tag_name == \"$tag\")")"
jq -e --arg target "$target" --argjson size "${#final[@]}" '.draft and .prerelease and .published_at==null and .target_commitish==$target and (.assets|length)==$size' <<< "$record" >/dev/null
for file in "${final[@]}"; do
 digest="sha256:$(sha256sum "$file" | cut -d' ' -f1)"
 jq -e --arg file "$file" --arg digest "$digest" 'any(.assets[];.name==$file and .digest==$digest and .state=="uploaded")' <<< "$record" >/dev/null
done
echo "Verified signed unpublished draft: $tag"
