# SK210 RTMP continuous receiver fix (0.2.9-private / code11)

Physical test: Intelbras iMX C CAIXA published actual H.264 frames via
RTMP to SK210 after verified camera linkage. Android Agent 0.2.8 created
35 frames and 3 events during intermittent periods, but showed
"Fonte RTMP salva, mas nenhum quadro foi recebido" between bursts. Save
of identical Mibo Smart URL did not restore steady video.

## Root-cause hypothesis grounded in code

CameraService recomputed `source.stalled(now)` every ~2 seconds.
RtmpCamera.stalled returned true after 15 seconds without decoded frames,
and disconnect() closed the **entire RTMP listening ServerSocket**. An
embedded RTMP publisher may keep the original TCP connection or not
retry until transmission is toggled. Consequently monitoring could
force port closure during a temporary video gap, rather than preserving
the camera's publish destination.

## Changes

- Keep listening socket bound across no-frame gaps: only an actual
  receiver failure should trigger replacement. **Do not report online**
  without frames within 15 seconds; camera status still becomes offline.
- Tolerate up to 60 seconds of publisher silence on an accepted RTMP
  socket before closing just that connection. New publishers can retry
  on the still-active listener, retaining the original stream key.
- Stage-specific, sanitized UI status for: no publisher, RTMP handshake,
  publish authorization, AVC setup, encoded frames with no decoder
  output, a publisher disconnect, or a failed listener. Never output
  camera credentials, saved URL or stream key in the diagnostics.
- Add 2 JVM tests proving a >15s video gap does not restart the listener
  and real listener failures do require recovery. Existing RTSP and
  FrameSurface/MP4/PDV output contracts preserved.
- Code11 migration prepared only. **Not applied** to production.
  No changes to VM, other clients, camera firmware, media path, IPs,
  PDV mappings or entitlement flags.

## Physical test / rollback

1. Overinstall 0.2.9 with the original certificate. Do not uninstall,
   reset camera, wipe encrypted evidence or change fiscal mappings.
2. Keep Intelbras **CAIXA – Ideal Life** on its already-saved local
   RTMP URL. Do not generate a new key unless necessary.
3. Pause Android Agent (preserve queue), update APK, then explicitly
   start it once. If camera never republishes, toggle its RTMP output
   off/on only after the new listener is ready, keeping the **same URL**.
4. Check new UI diagnostic stage, online/offline, fresh JPEG and event
   frames over time; confirm MP4 clips and PDV sale correlation before
   final cutover. A first image or online heartbeat alone is insufficient.
5. If sustained monitoring remains unavailable, stop Android Agent and
   restore the previously preserved Linux Agent camera binding through
   a deliberate, authorized rollback. Never run both on one fiscal camera.

Backend operational access and Android pilot expiry require separate
business authorization checks, not automated overrides.
