-- Select-only audit for the authorized organization. Use a read-only service
-- session and bind organization, inclusive lower bound and exclusive upper bound.
SELECT organization_id, camera_id, installation_id, host_id, vm_id, reason, classification,
       count(*) AS recommended_and_reserved,
       count(*) FILTER (WHERE response_id IS NOT NULL) AS provider_receipts,
       count(*) FILTER (WHERE state = 'completed') AS validated_responses,
       count(*) FILTER (WHERE state = 'inconclusive') AS inconclusive_responses,
       count(*) FILTER (WHERE state = 'ambiguous') AS ambiguous_dispatches,
       count(*) FILTER (WHERE state = 'reserved') AS unresolved_reservations,
       count(*) FILTER (WHERE state = 'aborted') AS revoked_before_dispatch,
       count(*) FILTER (WHERE usage ? 'inputTokens') AS receipts_with_reported_usage,
       sum((usage->>'inputTokens')::bigint) AS reported_input_tokens,
       sum((usage->>'outputTokens')::bigint) AS reported_output_tokens,
       sum((usage->>'reasoningTokens')::bigint) AS reported_reasoning_tokens,
       sum((estimated_pricing->>'totalCostUsd')::numeric) AS estimated_usd,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) AS provider_p95_ms
FROM inference_luna.attempts
WHERE organization_id = $1::uuid AND created_at >= $2::timestamptz AND created_at < $3::timestamptz
GROUP BY organization_id, camera_id, installation_id, host_id, vm_id, reason, classification
ORDER BY camera_id, installation_id, host_id, vm_id, classification, reason;
