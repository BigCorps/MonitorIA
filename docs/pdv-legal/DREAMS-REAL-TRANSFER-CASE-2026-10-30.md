# Dreams Foods — real transfer between LIFE/IDEAL (private evidence index)

**Purpose:** an acceptance case for a two-terminal, one-camera PDV pilot.
This file contains timestamps and integrity fingerprints only, not customer video,
faces, raw frames or payment details. **Do not commit the source footage to this repo.**
Observations are human-review labels, not an AI or sale reconciliation verdict.

## Source and provenance (2026-10-30, America/Sao_Paulo)

- Camera profile: v5, two **service** zones, four **ignore** zones.
- Left = LIFE terminal `8CFE728B0857` / right = IDEAL terminal `FC77706E2048`.
- LIFE sale `1610304020`: opened 21:54:00, paid 21:55:11, amount R$5.49.
- IDEAL sale `1610302832`: opened 21:55:00, paid 21:56:13, amount R$39.95.
- These are **fiscal references only**. Neither is certified as visually matched.

Private media uploaded in the operator's ChatGPT workspace (not a repo asset):

| Clip identifier | Approximate local start | Duration | Frames | SHA-256 |
| --- | --- | ---: | ---: | --- |
| `9623d86a-a76d-4539-ac93-75235f7e2e90` | ~21:54:22 | 125 s | 1,500 at 12fps | `cfacf68e39ec09b8e512534cbf089567f2ea2adc9e5b3208c5db61fc4423e07b` |
| `dd03edd4-15f7-4fa6-95ad-335842aba6b9` | ~21:56:24 | 84 s | 1,008 at 12fps | `bd3eb88ae2edd22c802d204f4b64c0f037f465f07c7d7c3231d0d0fabe60cb90` |

**Do not assume these time anchors are calibrated**; they were inferred from the
human-reviewed event timeline. Correlate with immutable frame PTS and an approved
calibration in the next live pilot.

## Human-reviewed events to reproduce

| Approx. local time | Human visual observation | What a safe analyzer may conclude |
| --- | --- | --- |
| 21:54:52 | Small item on the left service surface | Local presence only, not an identified SKU |
| 21:55:16 | Multiple bottles together on the right service surface | Provisional group on right |
| 21:55:40 | Bottles temporarily resting on the **left** surface | Left-zone presence is **not proof** of a LIFE sale |
| 21:56:10 | Bottles remain at left; a bag is manipulated at right | Do not infer transfer identity without continuous evidence |
| 21:56:31–38 | Bag with bottles rests on right surface | Right-zone bagging may be observed, not SKU-level count |
| 21:56:45–21:57:13 | Bag remains at right during other activity | No new checkout from static bag alone |
| ~21:57:20 | Bag is removed; both surfaces become empty | End of visible handling, not an unambiguous fiscal match |

The human observer reported temporary merchandise crossing between the zones
and returning in a bag on the right. That is a **candidate continuity hypothesis**,
not an identity-proven track.

## Required privacy-safe acceptance contract

1. Each service zone must have an independent authorized watcher on a single
   decoder/timeline; ignore areas must not generate item movement counts.
2. A product's presence in zone A followed by its presence in zone B does not
   establish identical product identity. No shared track ID unless jointly proven
   by continuous immutable frames, observable motion, occlusion handling and an
   explicitly reviewed cross-zone continuity contract.
3. No automatic duplicate count, fictitious checkout, charge, item/SKU matching
   or difference caused by crossing the ROI boundary.
4. If identity, clock, coverage or quantity cannot be proved, output
   `inconclusive`, `identityEstablished=false`, `unitsComparable=false`;
   the candidate fiscal sale key, registered units, observed units and difference
   remain null in the **cross-zone quantitative verdict**.
5. Fiscal-only import may still store both real sale IDs and their item quantities
   independently of RTMP, without certifying visual matching.
6. Include negative tests for an item appearing independently in both zones,
   two distinct but similar bottles, temporary occlusion and lost packets.
   Do not infer continuity by proximity, color, time alone, person appearance
   or terminal activity.
7. Capture audit: log original immutable frame IDs and PTS, timeline gaps, ROI
   configuration version, circuit status, attempts, authorization and hashes.
8. Candidate-to-approved transition requires measured clock calibration, real
   authenticated Supabase Storage, validated transfer identity/coverage,
   duplicate-free counts and operator approval. Keep commercial gates OFF before.

## Reproduction procedure (next authorized pilot only)

- Independently verify downloaded media against the SHA above and do not store
  source clips in GitHub/Vercel artifacts, provider logs, CI or public releases.
- If authorized, run a local/offline benchmark on private copies and publish only
  pseudonymized result metrics + hashes. Do **not** use these customer clips as
  free fixtures in untrusted hosted pipelines.
- After the Linux package/VM window, use new controlled simultaneous sales
  in LIFE and IDEAL, including a known temporary transfer, with calibrated
  timestamps and independent human SKU/unit audit. Do not assert a successful
  commercial count from this October clip alone.
