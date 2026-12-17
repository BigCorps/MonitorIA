# Onii — daily export pilot: admission and evidence

The homologation candidate reads the approved transaction-with-items .xlsx layout, verifies the store and day (GMT-3), groups by stable transaction identity, checks exact item/cart/payment arithmetic, and excludes consumer identity fields. Repeated rows are accepted only when the whole basket reconciles. A repeated export is idempotent; a disappeared or changed previously accepted transaction requires review, never deletion. Unknown status/payment/discount/layout is a file-level review, not a partial sale import.

## Release stages

1. Run the disposable Postgres test for the draft base and source staging SQL. The new table is separate from generic receipt and fiscal tables; no direct customer access. The source transaction timestamp is not a payment-completion or item registration timestamp.
2. Confirm configuration, active reviewed camera zone, customer administrator, site and terminal, and no competing fiscal provider. Only then migrate and enable the reviewed module. Do not use a generic module to insert Onii data.
3. Retrieve existing event/clip metadata through authenticated tenant-scoped historical and current grants. The candidate matcher requires the configured terminal zone, event time, one terminal signal and one ready hashed clip. Ambiguous or missing footage is not an inconsistency or a sale result. Actual clip integrity/media content must be checked separately.
4. Fiscal projection, job dispatch, association persistence, and analysis remain gated until separately homologated. Never turn a declined or cancelled attempt into a paid sale, infer a payment time, overwrite history, or launch an AI job merely because a file was received.

## Next-day manual pilot when automatic release is gated

Use complete prior-day export, not a rolling range. Compare with earlier same-day exports; check counts, products and cents, and date in Sao Paulo. Partition by actual capture authorization start/end. Review matching preserved clips only in the customer's approved scope; report absent, ambiguous, and outside-capture transactions separately. A successful file review does not establish uninterrupted camera recording; inspect the actual VM buffer retention and available storage (without restarting services or adjusting unrelated cameras). Do not silently treat pre-connection sales as discrepancies. If unverified, keep the sales analysis status pending/not verified rather than report a divergence.

No production migrations or feature flag changes are part of this candidate.
