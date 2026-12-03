# G2B.2 — enrollment and device management core (candidate)

Ports automatic discovery candidate selection (two fresh observations, global MAC only, exclude registered), final confirmation and atomic inventory addition with sequential names. Existing single/batch disconnect decision rules remain the reference. Windows enumerates explicitly selectable active Ethernet/Wi-Fi IPv4 /24–/30 networks and resolves the gateway only after choice. Existing network mismatch must be rejected before enrollment; all scans require explicit user action and same-root ownership. No actual network was scanned.

Local management implements name/operator, absence threshold 60–900s, pause/resume, photo path metadata and explicit removal tombstone with the legacy revision semantics. UI and actual photo thumbnail handling to follow. Ten synthetic assertions registered in core runner. No compilation/tests executed in this environment. No production, CI, installer, signature, Blob or Store change.
