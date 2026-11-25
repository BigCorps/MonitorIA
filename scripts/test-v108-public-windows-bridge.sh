#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dispatcher="$root/.github/workflows/release-agent-v106-store-prep.yml"
workflow="$root/.github/workflows/release-agent-v108-windows.yml"
stage="$root/scripts/stage-agent-v107-draft.sh"
cron="$root/.github/workflows/assistant-embeddings-worker.yml"
# All signing work must be an owner-dispatched Windows-only 1.0.8 candidate.
grep -Fq 'refs/heads/codex/agent-v108-rtmp-local' "$dispatcher"
grep -Fq 'inputs.windows_247_only == true' "$dispatcher"
grep -Fq "github.actor == 'BigCorps'" "$dispatcher"
grep -Fq 'refs/heads/codex/agent-v108-rtmp-local' "$workflow"
grep -Fq "github.actor == 'BigCorps'" "$workflow"
grep -Fq 'MONITORIA_STAGE_DOWNLOADS_DRAFT: v108' "$workflow"
grep -Fq 'secrets.MONITORIA_DOWNLOADS_PUBLISH_TOKEN' "$workflow"
grep -Fq "1.0.8" "$workflow"
grep -Fq 'GITHUB_ACTOR:-}" == BigCorps' "$stage"
grep -Fq '"$channel" == windows-247' "$stage"
grep -Fq 'stage_repository="BigCorps/MonitorIA-Downloads"' "$stage"
grep -Fq -- '--draft --prerelease' "$stage"
grep -Fq 'sha256sum' "$stage"
grep -Fq 'openssl pkeyutl -verify' "$stage"
# The pre-existing scheduled AI worker must remain disabled while public.
grep -Fq 'github.event.repository.private == true' "$cron"
bash -n "$stage"
echo 'MonitorIA 1.0.8 public-runner owner/windows-only guards: OK'
