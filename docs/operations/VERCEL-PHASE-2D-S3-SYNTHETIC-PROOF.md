# Phase 2D — synthetic direct S3 proof

The existing Ed25519 HTTPS synthetic proof remains unchanged functionally. This
separate route permits only one artificial 3,503-byte MP4 per signed request;
no customer or fiscal identifier or input video is accepted. Production only,
canonical host, original maximum 24-hour window, independent signing domain.
The new server-only S3 credentials must be Sensitive/Production only. They
bypass all Storage RLS and must never be shared with a VM, customer, preview,
development or client bundle. The VM receives only a fixed-scope 60-second
GET URL and authenticated cleanup receipt; neither is logged.

The service-role Storage REST upload uses upsert=false and cacheControl=0 in
the private audit-synthetic bucket; each object path is generated from the
signed random request ID and timestamp, scoped to the synthetic prefix.
The SDK signs only the direct project S3 endpoint, us-west-2. Receipt-bound
cleanup is permitted after URL expiry AND original request replay window;
there is no customer data path. If the VM cannot clean up, an operator must
remove only the reported synthetic run. Confirm the bucket is private and
verify cleanup using object metadata.

Run the Node 22 probe with --synthetic-only on the previously authorized
VM using its existing protected Ed25519 key. It validates unsigned/tampered
denial, two full downloads and exact HTTP Range, then tests the same URL
after expiration including range and explicit no-cache. A generic denial or
404 is not expiration evidence. The probe never logs the URL, receipt or file
contents. This is separate from prior Smart CDN OAuth validation.

Local evidence: 6 targeted tests (four new, two existing) passed, TypeScript
check passed, independent security review approved synthetic scope only.
No real video permission, durable real lease, real RLS, production gallery
publishing, migration, customer change, cron, or Agent activation is enabled.
A real shadow comparison requires separate approval/implementation and real
security/concurrency verification. Rollback: disable the time-window gate via
coordinated publish; expiry already denies new calls automatically.
