# Gemma 3 4B VIP pilot — 26/10/2026

User authorized DeepInfra 4B VIP-only testing after successful image demo.
Standard/Pesquisa IA policy and agent unchanged.

Production trials:
- Commit 2f2abcb: initial provider routed to google/gemma-3-4b-it (.05 input/.10 output USD per million).
- Commit 6aa88ed: minimum6000 output tokens, compact JSON and sanitized stop diagnostics.
- Confirmed finish=length at6000 output tokens on multiple calls.
- One recovered Entrada job completed with provider deepinfra/model google/gemma-3-4b-it.
  Two persisted calls: 10297 input/2177 output USD .00073255; 6981 input/2297 output USD .00057875.
  Combined USD .00131130. This is one event and not representative; failed paid calls are missing from ledger.
- Commit a149cf3: json_object with complete schema in prompt and strict local validation.
  Two first new image events rejected with deepinfra_invalid_structured_response.
- Restored prior Luna behavior. Pilot code preserved in history, env selector4B is ignored by restored code.
- TypeScript and24 relevant tests passed; local mock success did not predict production reliability.

Do not reactivate all VIP image traffic without isolated validation of representative frames,
full event JSON contract, error rate and provider-billed failed-call costs.
No DB schema or desktop agent changes.
