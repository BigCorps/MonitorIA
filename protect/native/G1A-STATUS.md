# G1a — deterministic Core (implementation candidate)

Scope: presence state and identification decisions only. The existing PowerShell implementation and commercial installer are untouched. No network probing, persistence, DPAPI, API, worker, installer or UI has been migrated in this commit.

Target for this pure Core: .NET 10 (LTS). SDK patch and deployment architecture will be pinned in the native build gate. Windows 10 support needs a separate compatibility decision: Microsoft limits supported Windows 10 releases/editions; do not silently remove support for existing customers.

- PresenceState ports Update-ProtectState, with monotonic nonnegative seconds and independent instances. Preserve the outstanding alert through router loss and restart; no duplicate absent event. Counters saturate at int.MaxValue, unlike legacy unbounded behavior; this does not alter thresholds.
- Identification ports Find-ProtectMatch and Find-ProtectBatchCandidates. Valid normalized MAC inputs have equivalent decisions; malformed/ambiguous keys now fail closed with ArgumentException before enrollment. No active scanning is implemented.
- Fixtures include 8 sequences, 51 snapshots, and native assertions of legacy identification cases. A test-only PowerShell harness executes the original State.ps1 and compares each native state field and transition using the same fixture. It also runs Test-State.ps1. Native identification assertions are not an automated cross-language differential for identification yet.
- Restore of previously alerted state is supported; persistence and worker-level entitlement/pause handling remain pending.

Validation command on a Windows development machine with .NET 10 SDK and Windows PowerShell 5.1:
```powershell
powershell -NoProfile -File protect/native/Test-CoreParity.ps1
```
No secrets, production calls or live network access required. This is a manual small gate; no new CI triggers, signing or artifacts. The current chat runtime does not provide .NET or PowerShell, so compilation and parity execution are **pending**, not approved. G1 remains open. Do not proceed to release or mark G1 passed on source review alone. Next: execute the parity test, review results, then port inventory and network contract.
