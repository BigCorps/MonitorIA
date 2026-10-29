# Original-packet timing observer — experimental, not enabled

`agent/src/integrations/original-packet-observer.ts` observes an additional
codec-copy `framehash` output from the same FFmpeg input. It neither starts a
process nor opens another camera connection. `originalPacketOutputArgs(false)`
returns an empty array. No existing runtime or installer imports this module.

The additional private channel contains original packet PTS/DTS, encoded size
and SHA-256. `OriginalPacketObserver` retains at most 20,000 packets, limits each
chunk/line/header and rejects restart, truncated metadata, duplicate PTS,
nonmonotonic DTS, unsupported streams or malformed input. A poisoned observer
must be replaced with a new run UUID. The runtime must keep draining the optional
pipe after a metadata failure so the camera process cannot block on backpressure.

`verifySegment` matches the entire ordered TS packet sequence uniquely against
the observed packets by exact SHA-256 and byte size. Every packet must have the
same observed PTS and DTS translation. Decoded frame PTS must match actual
packet PTS one-to-one. Missing frames, changed bytes, nonuniform translation,
ambiguous repeated identities and source gaps over 500 ms are rejected.

This calculation does not use CSV start/end, packet duration, HTTP time, clip
request time, receipts or `Date.now()`. Zero duration in source metadata is
accepted because it is not evidence used by the calculation. The result is a
relative run-domain observation, not a UTC anchor or an approval of purchase
coverage, product count, SKU or quantity semantics.

## Verified locally

Six tests in `test/agent-integration-original-packets.test.ts` passed. A real
FFmpeg synthetic MPEG-2 closed-GOP source with B-frames, nonzero starting PTS and
reset TS segment timestamps produced one input, a codec-copy segment output and
an independent codec-copy metadata output on fd3. Matched frame times spanned
5,000–8,900 ms as expected. Tests also cover gap rejection, metadata corruption,
restarts, static-identity ambiguity, changed packet hashes, changed DTS, missing
decoded frames and bounded retention. Agent TypeScript passed.

The zero-duration metadata test changes only the unused duration field; it is
not a claim of validation against a real camera with absent source durations.

## Remaining gates

- Windows/Bun fd3 behavior needs the actual Windows CI test. The local result
  only proves the Linux/Node path.
- Real camera codecs need validation. Exact raw packet identity worked for
  synthetic MPEG-2. The explicit `h264_vcl_annexb` mode uses the identical
  `h264_mp4toannexb,filter_units=pass_types=1-5` copy filter on both the original
  source metadata output and closed-TS reference output. This keeps exact VCL
  bytes while excluding mux-inserted non-VCL NALs; SHA-256 and byte size must
  still match uniquely. Synthetic Annex-B/TS AND AVCC/MKV inputs passed with
  B-frames and nonzero PTS. HEVC and unknown transforms are refused. H.264
  framehash can append side-data checksums: the parser explicitly recognizes
  them and never treats them as the encoded VCL checksum.
- `observeOriginalPacketSegment` makes a bounded private copy of a closed TS,
  hashes it, probes its actual decoded PTS and obtains codec-copy reference
  hashes from those same immutable bytes. It creates no RTSP input, but the
  offline FFprobe does decode that bounded file to verify frame timestamps.
  The test H.264 fixture is generated synthetic video stored as JSON/base64;
  Windows tests do not require the GPL libx264 encoder.
- The source sampler and timeline/outbox are not wired to the observer. Keep the
  previous `candidate_unverified` status until that whole chain is validated.
- A caller combining segments must check gaps across segment boundaries, not
  only each individual segment's reported maximum gap.
- Bind actual original packet observation, TS hash, selected JPEG hash and run
  into the immutable source manifest. Store the exact JPEG bundle across retry.
- Independently approved run calibration is still required to derive UTC. No
  packet observation self-approves its timing or grants complete coverage.

No build, release, production change, secret access or migration was performed.
