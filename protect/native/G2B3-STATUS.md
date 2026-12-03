# G2B.3 — durable local history and edit coordination (candidate)

NativeHistory stores up to 5000 binding-scoped absence/return events, with the stable outbox event IDs. The checkpoint drain writes history before enqueue/ACK, so restart/replay does not duplicate events and server ACK does not erase local history. The Desktop reads this history alongside legacy logs; no new retention promise beyond this bounded history. Other native events (network, actions, demo) still require projection.

InventoryMutationGate serializes a complete monitor tick (including sync, probe and durable checkpoint) with short explicit UI edits. It is separate from monitor.lock, which still blocks another worker, migration and pairing. No modal dialog should hold the new gate; use a bounded cancellation deadline and retry rather than force-stop a process. Need verify edit/worker races and latency in Windows. LocalBinding.ReadRoot is only for a caller who already owns this gate and verifies the adoption marker; it never authorizes monitoring. UI wiring follows separately.

Six synthetic assertions for history replay/ACK, binding, ID collision and gate contention registered in core runner. Not compiled or executed. No live operations, main, backend, installer, signing, Blob or Store changes.
