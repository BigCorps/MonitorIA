# Push lifecycle repair — 2026-10-17

## Proven causes and limits

React effect disposal only detaches listeners/aborts its probe; it did not revoke devices. However, background guard failures (401/403) and controller authentication failures called destructive cleanup. A missing storage marker also revoked the shared subscription. These paths could tear down a healthy registration during session revalidation. They now suspend confirmation without opting out, logging out, unsubscribing or deleting the device.

An authenticated replacement of the actual user/organization closes only the captured old backend binding. The endpoint requires its host-only device cookie plus the captured alias and generation; a replacement cookie or generation cannot be revoked by an old tab. It never clears the cookie or changes the provider/native subscription. Full cleanup remains explicit disable/logout only. Ambient Supabase SIGNED_OUT is not treated as an explicit logout request.

Confirmation now sends the prepared context snapshot, not a freshly substituted generation. Existing v16 subscription-change listeners and bounded polling remain. Confirmation still requires native PushManager proof, token, opted-in subscription, matching provider identity and durable SQL confirmation. A device_context_changed conflict permits one prepare/confirm retry only for the identical alias/session/app/generation; a replaced lease stops. SQL security functions are unchanged.

The durable device identifier remains the existing HttpOnly, Secure, host-only nonce. localStorage stores the existing non-secret consent/alias/generation marker, never the authoritative device capability. Reload uses read-only GET and does not mint a new device; idempotent prepare reuses the same cookie. Clearing all site data necessarily removes that capability.

## Existing infrastructure

App IDs remain distinct per exact Standard/VIP origin. OneSignal uses the isolated /onesignal/ worker and scope to preserve the root PWA/TWA worker. Root worker compatibility files are retained. The Typical configuration path fix from PR67 remains; no additional worker reset or key rotation is performed. Permission is requested from the existing explicit user gesture.

vercel.json already schedules /api/cron/avisos every minute. Its handler validates CRON_SECRET and existing database pilot gates, then runs recovery/scanning, dispatch and reconciliation. No duplicate cron is added. Push has no daily quota; the existing SMS/WhatsApp daily maximum of three and shared credit accounting are untouched by this repair.

The incremental migration revokes only the specific audited VIP binding authorized by the user, also requiring its device to be absent. It is idempotent and cannot affect a different orphan. No healthy subscription is modified.

## Production acceptance still required

The native Android AbortError/service_error recorded before this change is a separate observed failure, not proven to be caused by the lifecycle defect. Do not declare it fixed solely from unit tests or deployment readiness. After deployment, one explicit activation must produce an active device and matching binding. Reload/navigation must preserve both; a targeted admin test must find eligible subscriptions, and actual receipt must be confirmed by the recipient. Welcome is requested only after durable confirmation. Do not synthesize bindings or claim provider acceptance as delivery.

Logs contain stage, origin variant, permission, subscription presence, stable error code and explicit revocation reason only; no identifiers, credentials or provider payloads.

## Follow-up — 2026-10-17 (evening)

Production logs after deployment of the lifecycle repair show every revoke with `reason: "manual"` (explicit "Desativar"), and the orphan binding already revoked by the migration. Activation still stops before `confirm` because the browser's own `PushManager.subscribe()` fails with `AbortError` / `service_error` on both origins (OneSignal reports `enabled: no`, no token). The public VAPID keys of both apps are valid P-256 points and the scoped worker is served with the expected headers. The native diagnostic now also records a coarse `browserFamily` and `platform` (never the user agent) so the failing push service (e.g. Brave without Google push messaging, Android without Google services) can be identified.
