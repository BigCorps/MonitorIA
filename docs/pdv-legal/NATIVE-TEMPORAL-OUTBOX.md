# Optional native PDV sequence outbox

Source-only implementation on `feature/pdv-integration-agent`. No installers, releases or deployment are produced here. Enable only with `MONITORIA_PDV_TEMPORAL_ENABLED=true` and a fresh authenticated integration assignment.

After the existing ordinary clip completion succeeds, the optional path copies the existing clip into a private local outbox before ordinary temporary/preserved clip cleanup. It never reopens or changes ordinary completion. Upload happens on a separate sequential timer (15 seconds), using current token, server config and camera assignment. OFF performs no outbox I/O or uploads and starts no PDV timer.

Each directory has a stable session UUID, `clip.mp4` and atomic `item.json`. Metadata contains only authorized scope, relative work identity, clip timestamps/hash/size, TTL, attempts and retry time. No token, assignment, API credentials, RTSP or original media path is persisted. Media hash is checked after copy and before every upload. Evidence IDs remain derived from identical media by the existing sampler.

Limits: 100 MiB per clip, 50 pending clips, 500 MiB total, 24-hour retention, eight attempts. The retry attempt and exponential backoff (30 seconds to 30 minutes) are written before network access. A restart cannot reset the attempt count. Revoked/stale assignments never upload; retained work waits for refreshed authorization until TTL. Changed/corrupt content is discarded. Abandoned staging directories are removed on the next enabled queue operation. Admission failure does not modify ordinary video results.

The queue assumes the existing single-instance Agent process lock; it is not a multi-process shared filesystem queue. It uses atomic rename for restart recovery, without a promise of recovery after filesystem/power failure. Source MP4 copies consume more disk than a future JPEG-only outbox and each retry repeats bounded sampling. Local disk and CPU costs must be measured during real-camera homologation. Full queues or unavailable local disk can prevent PDV admission while ordinary monitoring continues. Retention cleanup runs when the optional queue is enabled; disabling the feature leaves private files inert until re-enabled or explicit local cleanup.

This is transport durability, not validated purchase segmentation/count accuracy. Existing clips can be incomplete; sequence coverage remains incomplete. Real camera and API tests are still required.
